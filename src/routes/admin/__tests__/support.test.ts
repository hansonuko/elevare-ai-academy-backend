import { beforeEach, describe, expect, it, vi } from 'vitest'
import { app } from '../../../index'
import { createTestToken } from '../../../test-helpers/auth'
import { createSupabaseMock } from '../../../test-helpers/supabase-mock'

const { getSupabaseClientMock } = vi.hoisted(() => ({ getSupabaseClientMock: vi.fn() }))
vi.mock('../../../lib/supabase', () => ({ getSupabaseClient: getSupabaseClientMock }))

const testEnv = { APP_BASE_URL: 'http://localhost:3000' } as unknown as Env
const authHeader = (token: string) => ({ Authorization: `Bearer ${token}` })

beforeEach(() => {
  getSupabaseClientMock.mockReset()
})

describe('GET /admin/support/tickets', () => {
  it('rejects a student', async () => {
    const token = await createTestToken({ role: 'student' })
    const res = await app.request('/admin/support/tickets', { headers: authHeader(token) }, testEnv)
    expect(res.status).toBe(403)
  })

  it('lists every ticket with resolved user emails', async () => {
    const supabase = createSupabaseMock([
      { data: [{ id: 't1', user_id: 'u1', subject: 'Help', status: 'open', created_at: 't1', updated_at: 't1' }], error: null },
      { data: [{ id: 'u1', email: 'student@example.com' }], error: null },
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken({ role: 'admin' })
    const res = await app.request('/admin/support/tickets', { headers: authHeader(token) }, testEnv)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual([
      { id: 't1', userId: 'u1', userEmail: 'student@example.com', subject: 'Help', status: 'open', createdAt: 't1', updatedAt: 't1' },
    ])
  })
})

describe('POST /admin/support/tickets/:id/messages', () => {
  it('replies and flips the ticket to pending', async () => {
    const supabase = createSupabaseMock([
      { data: { id: 'm1', author_id: 'admin-1', body: 'Looking into it', created_at: 't1' }, error: null },
      { data: null, error: null }, // status update
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken({ sub: 'admin-1', role: 'admin' })
    const res = await app.request(
      '/admin/support/tickets/t1/messages',
      { method: 'POST', headers: { ...authHeader(token), 'Content-Type': 'application/json' }, body: JSON.stringify({ body: 'Looking into it' }) },
      testEnv,
    )
    expect(res.status).toBe(201)
  })
})

describe('PATCH /admin/support/tickets/:id', () => {
  it('updates ticket status', async () => {
    const supabase = createSupabaseMock([
      { data: { id: 't1', subject: 'Help', status: 'resolved', created_at: 't1', updated_at: 't2' }, error: null },
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken({ role: 'admin' })
    const res = await app.request(
      '/admin/support/tickets/t1',
      { method: 'PATCH', headers: { ...authHeader(token), 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'resolved' }) },
      testEnv,
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ status: 'resolved' })
  })

  it('404s an unknown ticket', async () => {
    const supabase = createSupabaseMock([{ data: null, error: null }])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken({ role: 'admin' })
    const res = await app.request(
      '/admin/support/tickets/missing',
      { method: 'PATCH', headers: { ...authHeader(token), 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'resolved' }) },
      testEnv,
    )
    expect(res.status).toBe(404)
  })
})
