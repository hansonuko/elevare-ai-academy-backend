import { beforeEach, describe, expect, it, vi } from 'vitest'
import { app } from '../../../index'
import { createTestToken } from '../../../test-helpers/auth'
import { createSupabaseMock } from '../../../test-helpers/supabase-mock'

const { getSupabaseClientMock } = vi.hoisted(() => ({ getSupabaseClientMock: vi.fn() }))
vi.mock('../../../lib/supabase', () => ({ getSupabaseClient: getSupabaseClientMock }))

const testEnv = {
  APP_BASE_URL: 'http://localhost:3000',
  SUPABASE_URL: 'https://test.supabase.co',
} as unknown as Env

beforeEach(() => {
  getSupabaseClientMock.mockReset()
})

describe('GET /admin/referrals/flagged', () => {
  it('rejects a student', async () => {
    const token = await createTestToken({ role: 'student' })
    const res = await app.request(
      '/admin/referrals/flagged',
      { headers: { Authorization: `Bearer ${token}` } },
      testEnv,
    )
    expect(res.status).toBe(403)
  })

  it('returns flagged referrals with referrer/referred emails', async () => {
    const supabase = createSupabaseMock([
      {
        data: [
          {
            id: 'ref-1',
            referrer_id: 'u1',
            referred_id: 'u2',
            code_used: 'ABCD1234',
            status: 'verified',
            fraud_reason: 'Signup IP matches the referrer’s own signup IP',
            ip: '1.2.3.4',
            created_at: '2026-01-01T00:00:00Z',
          },
        ],
        error: null,
      },
      { data: [{ id: 'u1', email: 'referrer@example.com' }, { id: 'u2', email: 'referred@example.com' }], error: null },
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken({ role: 'admin' })
    const res = await app.request(
      '/admin/referrals/flagged',
      { headers: { Authorization: `Bearer ${token}` } },
      testEnv,
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual([
      {
        id: 'ref-1',
        referrerEmail: 'referrer@example.com',
        referredEmail: 'referred@example.com',
        codeUsed: 'ABCD1234',
        status: 'verified',
        fraudReason: 'Signup IP matches the referrer’s own signup IP',
        ip: '1.2.3.4',
        createdAt: '2026-01-01T00:00:00Z',
      },
    ])
  })
})

describe('PATCH /admin/referrals/:id/clear-fraud', () => {
  it('clears the fraud flag for an admin', async () => {
    const supabase = createSupabaseMock([
      {
        data: {
          id: 'ref-1',
          fraud_flag: false,
          fraud_cleared_by: 'admin-1',
          fraud_cleared_at: '2026-01-02T00:00:00Z',
        },
        error: null,
      },
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken({ role: 'admin' })
    const res = await app.request(
      '/admin/referrals/ref-1/clear-fraud',
      { method: 'PATCH', headers: { Authorization: `Bearer ${token}` } },
      testEnv,
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ fraud_flag: false })
  })

  it('returns 404 for a missing referral', async () => {
    const supabase = createSupabaseMock([{ data: null, error: null }])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken({ role: 'admin' })
    const res = await app.request(
      '/admin/referrals/missing/clear-fraud',
      { method: 'PATCH', headers: { Authorization: `Bearer ${token}` } },
      testEnv,
    )
    expect(res.status).toBe(404)
  })
})
