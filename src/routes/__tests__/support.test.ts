import { beforeEach, describe, expect, it, vi } from 'vitest'
import { app } from '../../index'
import { createTestToken } from '../../test-helpers/auth'
import { createSupabaseMock } from '../../test-helpers/supabase-mock'

const { getSupabaseClientMock } = vi.hoisted(() => ({ getSupabaseClientMock: vi.fn() }))
vi.mock('../../lib/supabase', () => ({ getSupabaseClient: getSupabaseClientMock }))

const testEnv = { APP_BASE_URL: 'http://localhost:3000' } as unknown as Env
const authHeader = (token: string) => ({ Authorization: `Bearer ${token}` })

beforeEach(() => {
  getSupabaseClientMock.mockReset()
})

describe('GET /support/tickets', () => {
  it('requires auth', async () => {
    const res = await app.request('/support/tickets', {}, testEnv)
    expect(res.status).toBe(401)
  })

  it('lists only the caller’s own tickets', async () => {
    const supabase = createSupabaseMock([
      { data: [{ id: 't1', subject: 'Can’t access course', status: 'open', created_at: 't1', updated_at: 't1' }], error: null },
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken()
    const res = await app.request('/support/tickets', { headers: authHeader(token) }, testEnv)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject([{ id: 't1', status: 'open' }])
  })
})

describe('POST /support/tickets', () => {
  it('opens a ticket with its first message', async () => {
    const supabase = createSupabaseMock([
      { data: { id: 't1', subject: 'Billing question', status: 'open', created_at: 't1', updated_at: 't1' }, error: null },
      { data: null, error: null }, // first message insert
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken()
    const res = await app.request(
      '/support/tickets',
      {
        method: 'POST',
        headers: { ...authHeader(token), 'Content-Type': 'application/json' },
        body: JSON.stringify({ subject: 'Billing question', body: 'I was charged twice.' }),
      },
      testEnv,
    )
    expect(res.status).toBe(201)
    expect(await res.json()).toMatchObject({ id: 't1', subject: 'Billing question' })
  })
})

describe('GET /support/tickets/:id', () => {
  it('404s when the ticket is not the caller’s own', async () => {
    const supabase = createSupabaseMock([{ data: null, error: null }])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken()
    const res = await app.request('/support/tickets/t1', { headers: authHeader(token) }, testEnv)
    expect(res.status).toBe(404)
  })

  it('returns the message thread for an owned ticket', async () => {
    const supabase = createSupabaseMock([
      { data: { id: 't1' }, error: null }, // ownership check
      { data: [{ id: 'm1', author_id: 'user-123', body: 'Help!', created_at: 't1' }], error: null },
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken()
    const res = await app.request('/support/tickets/t1', { headers: authHeader(token) }, testEnv)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject([{ id: 'm1', body: 'Help!' }])
  })
})

describe('POST /support/tickets/:id/messages', () => {
  it('posts a reply and reopens a resolved ticket', async () => {
    const supabase = createSupabaseMock([
      { data: { id: 't1' }, error: null }, // ownership check
      { data: { id: 'm2', author_id: 'user-123', body: 'Still broken', created_at: 't2' }, error: null },
      { data: null, error: null }, // reopen update
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken()
    const res = await app.request(
      '/support/tickets/t1/messages',
      { method: 'POST', headers: { ...authHeader(token), 'Content-Type': 'application/json' }, body: JSON.stringify({ body: 'Still broken' }) },
      testEnv,
    )
    expect(res.status).toBe(201)
    expect(supabase.from).toHaveBeenCalledWith('support_tickets')
  })
})
