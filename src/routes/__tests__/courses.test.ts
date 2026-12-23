import { beforeEach, describe, expect, it, vi } from 'vitest'
import { app } from '../../index'
import { createTestToken } from '../../test-helpers/auth'
import { createSupabaseMock } from '../../test-helpers/supabase-mock'

const { getSupabaseClientMock } = vi.hoisted(() => ({ getSupabaseClientMock: vi.fn() }))
vi.mock('../../lib/supabase', () => ({ getSupabaseClient: getSupabaseClientMock }))

const testEnv = {
  APP_BASE_URL: 'http://localhost:3000',
  SUPABASE_URL: 'https://test.supabase.co',
} as unknown as Env

beforeEach(() => {
  getSupabaseClientMock.mockReset()
})

describe('GET /courses', () => {
  it('lists published courses without requiring auth', async () => {
    const supabase = createSupabaseMock([
      { data: [{ id: 'c1', title: 'Web Dev 101', slug: 'web-dev-101' }], error: null },
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const res = await app.request('/courses', {}, testEnv)
    expect(res.status).toBe(200)
    expect(await res.json()).toHaveLength(1)
  })
})

describe('GET /courses/:slug', () => {
  it('requires auth', async () => {
    const res = await app.request('/courses/web-dev-101', {}, testEnv)
    expect(res.status).toBe(401)
  })

  it('returns 404 when the course does not exist or is unpublished', async () => {
    const supabase = createSupabaseMock([{ data: null, error: null }])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken()
    const res = await app.request(
      '/courses/missing',
      { headers: { Authorization: `Bearer ${token}` } },
      testEnv,
    )
    expect(res.status).toBe(404)
  })

  it('returns the module/lesson tree for an authenticated student', async () => {
    const supabase = createSupabaseMock([
      {
        data: {
          id: 'c1',
          title: 'Web Dev 101',
          slug: 'web-dev-101',
          modules: [{ id: 'm1', title: 'Intro', lessons: [{ id: 'l1', title: 'Welcome' }] }],
        },
        error: null,
      },
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken()
    const res = await app.request(
      '/courses/web-dev-101',
      { headers: { Authorization: `Bearer ${token}` } },
      testEnv,
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ slug: 'web-dev-101' })
  })

  it('blocks a priced course behind a 402 until the student has a paid enrollment', async () => {
    const supabase = createSupabaseMock([
      { data: { id: 'c1', title: 'Web Dev 101', slug: 'web-dev-101', price_ngn: 50000, modules: [] }, error: null },
      { data: { status: 'pending' }, error: null },
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken()
    const res = await app.request(
      '/courses/web-dev-101',
      { headers: { Authorization: `Bearer ${token}` } },
      testEnv,
    )
    expect(res.status).toBe(402)
    expect(await res.json()).toMatchObject({ error: 'payment_required', courseId: 'c1', priceNgn: 50000 })
  })

  it('allows a priced course once the student has a paid enrollment', async () => {
    const supabase = createSupabaseMock([
      { data: { id: 'c1', title: 'Web Dev 101', slug: 'web-dev-101', price_ngn: 50000, modules: [] }, error: null },
      { data: { status: 'paid' }, error: null },
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken()
    const res = await app.request(
      '/courses/web-dev-101',
      { headers: { Authorization: `Bearer ${token}` } },
      testEnv,
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ slug: 'web-dev-101' })
  })

  it('never leaks a quiz question correct answer to the student', async () => {
    const supabase = createSupabaseMock([
      {
        data: {
          id: 'c1',
          title: 'Web Dev 101',
          slug: 'web-dev-101',
          modules: [
            {
              id: 'm1',
              title: 'Intro',
              lessons: [
                {
                  id: 'l1',
                  title: 'Quiz',
                  content_type: 'quiz',
                  quiz_questions: [
                    {
                      id: 'q1',
                      question_type: 'multiple_choice',
                      prompt: 'Pick one',
                      position: 0,
                      options: [
                        { id: 'o1', text: 'Wrong', isCorrect: false },
                        { id: 'o2', text: 'Right', isCorrect: true },
                      ],
                    },
                    {
                      id: 'q2',
                      question_type: 'short_answer',
                      prompt: 'Capital of France?',
                      position: 1,
                      options: null,
                      correct_answer: 'Paris',
                    },
                  ],
                },
              ],
            },
          ],
        },
        error: null,
      },
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken()
    const res = await app.request(
      '/courses/web-dev-101',
      { headers: { Authorization: `Bearer ${token}` } },
      testEnv,
    )
    expect(res.status).toBe(200)
    const bodyText = await res.text()
    expect(bodyText).not.toContain('isCorrect')
    expect(bodyText).not.toContain('correct_answer')
    expect(bodyText).not.toContain('Paris')

    const body = JSON.parse(bodyText) as {
      modules: { lessons: { quiz_questions: { options: { id: string; text: string }[] | null }[] }[] }[]
    }
    expect(body.modules[0].lessons[0].quiz_questions[0].options).toEqual([
      { id: 'o1', text: 'Wrong' },
      { id: 'o2', text: 'Right' },
    ])
  })
})
