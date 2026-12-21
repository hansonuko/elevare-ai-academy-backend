import { beforeEach, describe, expect, it, vi } from 'vitest'
import app from '../../index'
import { createTestToken } from '../../test-helpers/auth'
import { createSupabaseMock } from '../../test-helpers/supabase-mock'

const { getSupabaseClientMock } = vi.hoisted(() => ({ getSupabaseClientMock: vi.fn() }))
vi.mock('../../lib/supabase', () => ({ getSupabaseClient: getSupabaseClientMock }))

const testEnv = {
  APP_BASE_URL: 'http://localhost:3000',
  SUPABASE_JWT_SECRET: 'test-secret',
} as unknown as Env

beforeEach(() => {
  getSupabaseClientMock.mockReset()
})

async function putProgress(body: unknown, token: string) {
  return app.request(
    '/progress/lessons/lesson-1',
    {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    testEnv,
  )
}

describe('PUT /progress/lessons/:lessonId', () => {
  it('requires auth', async () => {
    const res = await putProgress({ completed: true }, 'not-a-real-token')
    expect(res.status).toBe(401)
  })

  it('records completion without issuing a certificate when the course is not finished', async () => {
    const supabase = createSupabaseMock([
      // lessons lookup
      { data: { id: 'lesson-1', module_id: 'm1', modules: { course_id: 'course-1' } }, error: null },
      // lesson_progress upsert
      { data: { id: 'p1', completed_at: '2026-01-01T00:00:00Z' }, error: null },
      // maybeIssueCertificate: modules for course
      { data: [{ id: 'm1' }], error: null },
      // maybeIssueCertificate: lessons for those modules (2 total)
      { data: [{ id: 'lesson-1' }, { id: 'lesson-2' }], error: null },
      // maybeIssueCertificate: completed count (only 1 of 2)
      { data: null, error: null, count: 1 },
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken('test-secret')
    const res = await putProgress({ completed: true }, token)
    expect(res.status).toBe(200)
    const body = (await res.json()) as { certificate: { id: string } | null }
    expect(body.certificate).toBeNull()
  })

  it('issues a certificate exactly when the last lesson completes', async () => {
    const supabase = createSupabaseMock([
      { data: { id: 'lesson-1', module_id: 'm1', modules: { course_id: 'course-1' } }, error: null },
      { data: { id: 'p1', completed_at: '2026-01-01T00:00:00Z' }, error: null },
      { data: [{ id: 'm1' }], error: null },
      { data: [{ id: 'lesson-1' }], error: null },
      { data: null, error: null, count: 1 },
      // no existing certificate
      { data: null, error: null },
      // newly issued certificate
      { data: { id: 'cert-1', verification_code: 'ABCD1234WXYZ' }, error: null },
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken('test-secret')
    const res = await putProgress({ completed: true }, token)
    expect(res.status).toBe(200)
    const body = (await res.json()) as { certificate: { id: string } | null }
    expect(body.certificate).toMatchObject({ id: 'cert-1' })
  })

  it('does not re-issue a certificate that already exists (idempotent)', async () => {
    const supabase = createSupabaseMock([
      { data: { id: 'lesson-1', module_id: 'm1', modules: { course_id: 'course-1' } }, error: null },
      { data: { id: 'p1', completed_at: '2026-01-01T00:00:00Z' }, error: null },
      { data: [{ id: 'm1' }], error: null },
      { data: [{ id: 'lesson-1' }], error: null },
      { data: null, error: null, count: 1 },
      // already issued previously
      { data: { id: 'cert-1', verification_code: 'ABCD1234WXYZ' }, error: null },
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken('test-secret')
    const res = await putProgress({ completed: true }, token)
    expect(res.status).toBe(200)
    const body = (await res.json()) as { certificate: { id: string } | null }
    expect(body.certificate).toMatchObject({ id: 'cert-1' })
    // Only 6 calls — no insert attempted once an existing certificate is found.
    expect(supabase.from).toHaveBeenCalledTimes(6)
  })
})

describe('GET /progress/courses/:courseId', () => {
  it('returns completed lesson ids for the authenticated student', async () => {
    const supabase = createSupabaseMock([
      { data: [{ id: 'm1' }], error: null },
      { data: [{ id: 'lesson-1' }, { id: 'lesson-2' }], error: null },
      { data: [{ lesson_id: 'lesson-1' }], error: null },
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken('test-secret')
    const res = await app.request(
      '/progress/courses/course-1',
      { headers: { Authorization: `Bearer ${token}` } },
      testEnv,
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ completedLessonIds: ['lesson-1'], totalLessons: 2 })
  })
})
