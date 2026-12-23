import { beforeEach, describe, expect, it, vi } from 'vitest'
import { app } from '../../../index'
import { createTestToken } from '../../../test-helpers/auth'
import { createSupabaseMock } from '../../../test-helpers/supabase-mock'

const { getSupabaseClientMock } = vi.hoisted(() => ({ getSupabaseClientMock: vi.fn() }))
vi.mock('../../../lib/supabase', () => ({ getSupabaseClient: getSupabaseClientMock }))

// Mocked at the lib level, not via a global `fetch` stub — see rooms.test.ts's note on why
// stubbing/unstubbing fetch in a file that also mints real JWTs breaks the JWKS mock
// test-helpers/auth.ts installs once at import time for this whole file.
const {
  getAuthUserMock,
  setUserBanMock,
  confirmUserEmailMock,
  generateMagicLinkMock,
} = vi.hoisted(() => ({
  getAuthUserMock: vi.fn(),
  setUserBanMock: vi.fn(),
  confirmUserEmailMock: vi.fn(),
  generateMagicLinkMock: vi.fn(),
}))
vi.mock('../../../lib/supabase-admin', () => ({
  getAuthUser: getAuthUserMock,
  setUserBan: setUserBanMock,
  confirmUserEmail: confirmUserEmailMock,
  generateMagicLink: generateMagicLinkMock,
}))

const testEnv = { APP_BASE_URL: 'http://localhost:3000' } as unknown as Env
const authHeader = (token: string) => ({ Authorization: `Bearer ${token}` })

beforeEach(() => {
  getSupabaseClientMock.mockReset()
  getAuthUserMock.mockReset()
  setUserBanMock.mockReset()
  confirmUserEmailMock.mockReset()
  generateMagicLinkMock.mockReset()
})

describe('GET /admin/users', () => {
  it('rejects a student', async () => {
    const token = await createTestToken({ role: 'student' })
    const res = await app.request('/admin/users', { headers: authHeader(token) }, testEnv)
    expect(res.status).toBe(403)
  })

  it('searches profiles by email/name', async () => {
    const supabase = createSupabaseMock([
      { data: [{ id: 'u1', email: 'ada@example.com', full_name: 'Ada Lovelace', referral_code: 'ABC123', created_at: 't1' }], error: null },
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken({ role: 'admin' })
    const res = await app.request('/admin/users?search=ada', { headers: authHeader(token) }, testEnv)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject([{ id: 'u1', email: 'ada@example.com' }])
  })
})

describe('GET /admin/users/:id', () => {
  it('404s an unknown user', async () => {
    const supabase = createSupabaseMock([{ data: null, error: null }])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken({ role: 'admin' })
    const res = await app.request('/admin/users/missing', { headers: authHeader(token) }, testEnv)
    expect(res.status).toBe(404)
  })

  it('returns profile + wallet + team size + auth status', async () => {
    const supabase = createSupabaseMock([
      { data: { id: 'u1', email: 'ada@example.com', full_name: 'Ada Lovelace', referral_code: 'ABC123', created_at: 't1' }, error: null },
      { data: { available_balance_ngn: 5000, pending_balance_ngn: 0, lifetime_earned_ngn: 5000 }, error: null },
      { data: null, error: null, count: 2 },
    ])
    getSupabaseClientMock.mockReturnValue(supabase)
    getAuthUserMock.mockResolvedValue({
      id: 'u1',
      app_metadata: { role: 'student' },
      email_confirmed_at: '2026-01-01T00:00:00Z',
      banned_until: null,
    })

    const token = await createTestToken({ role: 'admin' })
    const res = await app.request('/admin/users/u1', { headers: authHeader(token) }, testEnv)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({
      id: 'u1',
      teamSize: 2,
      wallet: { available_balance_ngn: 5000 },
      role: 'student',
      emailConfirmedAt: '2026-01-01T00:00:00Z',
      bannedUntil: null,
    })
  })
})

describe('POST /admin/users/:id/suspend', () => {
  it('bans the user and writes an audit log', async () => {
    const supabase = createSupabaseMock([{ data: null, error: null }])
    getSupabaseClientMock.mockReturnValue(supabase)
    setUserBanMock.mockResolvedValue(undefined)

    const token = await createTestToken({ sub: 'admin-1', role: 'admin' })
    const res = await app.request('/admin/users/u1/suspend', { method: 'POST', headers: authHeader(token) }, testEnv)
    expect(res.status).toBe(200)
    expect(setUserBanMock).toHaveBeenCalledWith(testEnv, 'u1', '876000h')
    expect(supabase.from).toHaveBeenCalledWith('audit_logs')
  })
})

describe('POST /admin/users/:id/verify-email', () => {
  it('confirms the email', async () => {
    const supabase = createSupabaseMock([{ data: null, error: null }])
    getSupabaseClientMock.mockReturnValue(supabase)
    confirmUserEmailMock.mockResolvedValue(undefined)

    const token = await createTestToken({ role: 'admin' })
    const res = await app.request('/admin/users/u1/verify-email', { method: 'POST', headers: authHeader(token) }, testEnv)
    expect(res.status).toBe(200)
    expect(confirmUserEmailMock).toHaveBeenCalledWith(testEnv, 'u1')
  })
})

describe('POST /admin/users/:id/adjust-wallet', () => {
  it('rejects a plain admin (super_admin only)', async () => {
    const token = await createTestToken({ role: 'admin' })
    const res = await app.request(
      '/admin/users/u1/adjust-wallet',
      { method: 'POST', headers: { ...authHeader(token), 'Content-Type': 'application/json' }, body: JSON.stringify({ amountNgn: 1000, reason: 'Goodwill credit' }) },
      testEnv,
    )
    expect(res.status).toBe(403)
  })

  it('calls the admin_adjust_wallet RPC for a super_admin', async () => {
    const supabase = createSupabaseMock([], [{ data: null, error: null }])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken({ sub: 'admin-1', role: 'super_admin' })
    const res = await app.request(
      '/admin/users/u1/adjust-wallet',
      { method: 'POST', headers: { ...authHeader(token), 'Content-Type': 'application/json' }, body: JSON.stringify({ amountNgn: -500, reason: 'Chargeback correction' }) },
      testEnv,
    )
    expect(res.status).toBe(200)
    expect(supabase.rpc).toHaveBeenCalledWith('admin_adjust_wallet', {
      p_user_id: 'u1',
      p_amount_ngn: -500,
      p_actor_id: 'admin-1',
      p_reason: 'Chargeback correction',
    })
  })

  it('404s when the user has no wallet yet', async () => {
    const supabase = createSupabaseMock([], [{ data: null, error: { message: 'wallet not found for user u1' } }])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken({ role: 'super_admin' })
    const res = await app.request(
      '/admin/users/u1/adjust-wallet',
      { method: 'POST', headers: { ...authHeader(token), 'Content-Type': 'application/json' }, body: JSON.stringify({ amountNgn: 1000, reason: 'test' }) },
      testEnv,
    )
    expect(res.status).toBe(404)
  })
})

describe('POST /admin/users/:id/impersonate', () => {
  it('generates a magic link and logs it', async () => {
    const supabase = createSupabaseMock([
      { data: { email: 'ada@example.com' }, error: null },
      { data: null, error: null }, // audit log insert
    ])
    getSupabaseClientMock.mockReturnValue(supabase)
    generateMagicLinkMock.mockResolvedValue({ actionLink: 'https://test.supabase.co/auth/v1/verify?token=abc' })

    const token = await createTestToken({ sub: 'admin-1', role: 'admin' })
    const res = await app.request(
      '/admin/users/u1/impersonate',
      { method: 'POST', headers: { ...authHeader(token), 'Content-Type': 'application/json' }, body: JSON.stringify({ reason: 'Debugging a course-access issue' }) },
      testEnv,
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ actionLink: 'https://test.supabase.co/auth/v1/verify?token=abc' })
    expect(generateMagicLinkMock).toHaveBeenCalledWith(testEnv, 'ada@example.com', 'http://localhost:3000')
    expect(supabase.from).toHaveBeenCalledWith('audit_logs')
  })

  it('404s when the target user has no profile', async () => {
    const supabase = createSupabaseMock([{ data: null, error: null }])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken({ role: 'admin' })
    const res = await app.request(
      '/admin/users/missing/impersonate',
      { method: 'POST', headers: { ...authHeader(token), 'Content-Type': 'application/json' }, body: JSON.stringify({ reason: 'test' }) },
      testEnv,
    )
    expect(res.status).toBe(404)
  })
})
