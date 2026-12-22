import { beforeEach, describe, expect, it, vi } from 'vitest'
import app from '../../../index'
import { createTestToken } from '../../../test-helpers/auth'
import { createSupabaseMock } from '../../../test-helpers/supabase-mock'

const { getSupabaseClientMock } = vi.hoisted(() => ({ getSupabaseClientMock: vi.fn() }))
vi.mock('../../../lib/supabase', () => ({ getSupabaseClient: getSupabaseClientMock }))

const testEnv = {
  APP_BASE_URL: 'http://localhost:3000',
  SUPABASE_JWT_SECRET: 'test-secret',
} as unknown as Env

beforeEach(() => {
  getSupabaseClientMock.mockReset()
})

describe('POST /admin/courses', () => {
  it('rejects requests without a bearer token', async () => {
    const res = await app.request(
      '/admin/courses',
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
      testEnv,
    )
    expect(res.status).toBe(401)
  })

  it('rejects a student', async () => {
    const token = await createTestToken('test-secret', { role: 'student' })
    const res = await app.request(
      '/admin/courses',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Course', slug: 'course', track: 'web_dev' }),
      },
      testEnv,
    )
    expect(res.status).toBe(403)
  })

  it('creates a course for an admin', async () => {
    const supabase = createSupabaseMock([
      {
        data: {
          id: 'course-1',
          title: 'Web Dev 101',
          slug: 'web-dev-101',
          track: 'web_dev',
          price_ngn: 0,
          is_published: false,
        },
        error: null,
      },
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken('test-secret', { role: 'admin' })
    const res = await app.request(
      '/admin/courses',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Web Dev 101', slug: 'web-dev-101', track: 'web_dev' }),
      },
      testEnv,
    )
    expect(res.status).toBe(201)
    expect(await res.json()).toMatchObject({ slug: 'web-dev-101' })
    expect(supabase.from).toHaveBeenCalledWith('courses')
  })

  it('rejects an invalid slug', async () => {
    const token = await createTestToken('test-secret', { role: 'admin' })
    const res = await app.request(
      '/admin/courses',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Course', slug: 'Not A Slug', track: 'web_dev' }),
      },
      testEnv,
    )
    expect(res.status).toBe(400)
  })

  it('reports a conflict when the slug already exists', async () => {
    const supabase = createSupabaseMock([
      { data: null, error: { code: '23505', message: 'duplicate key' } },
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken('test-secret', { role: 'admin' })
    const res = await app.request(
      '/admin/courses',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Course', slug: 'course', track: 'web_dev' }),
      },
      testEnv,
    )
    expect(res.status).toBe(409)
  })
})

describe('DELETE /admin/courses/:id', () => {
  it('deletes a course for an admin', async () => {
    const supabase = createSupabaseMock([{ data: null, error: null }])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken('test-secret', { role: 'super_admin' })
    const res = await app.request(
      '/admin/courses/course-1',
      { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } },
      testEnv,
    )
    expect(res.status).toBe(204)
  })
})
