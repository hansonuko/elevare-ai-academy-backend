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

    const token = await createTestToken('test-secret')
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

    const token = await createTestToken('test-secret')
    const res = await app.request(
      '/courses/web-dev-101',
      { headers: { Authorization: `Bearer ${token}` } },
      testEnv,
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ slug: 'web-dev-101' })
  })
})
