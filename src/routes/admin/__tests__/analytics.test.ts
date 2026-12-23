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

describe('GET /admin/analytics', () => {
  it('rejects a student', async () => {
    const token = await createTestToken({ role: 'student' })
    const res = await app.request('/admin/analytics', { headers: authHeader(token) }, testEnv)
    expect(res.status).toBe(403)
  })

  it('aggregates signups, funnel, revenue, payout volume, and completion', async () => {
    const supabase = createSupabaseMock([
      { data: [{ created_at: '2026-01-01T10:00:00Z' }, { created_at: '2026-01-01T12:00:00Z' }, { created_at: '2026-01-02T09:00:00Z' }], error: null },
      { data: null, error: null, count: 10 }, // total referrals
      { data: null, error: null, count: 6 }, // verified or paid
      { data: null, error: null, count: 4 }, // paid
      { data: [{ amount_paid_ngn: 350000 }, { amount_paid_ngn: 9999 }], error: null }, // paid enrollment amounts
      { data: [{ amount_ngn: 5000 }], error: null }, // paid payout amounts
      { data: null, error: null, count: 3 }, // certificates
      { data: null, error: null, count: 5 }, // paid enrollments
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken({ role: 'admin' })
    const res = await app.request('/admin/analytics', { headers: authHeader(token) }, testEnv)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      signupsByDay: [
        { day: '2026-01-01', count: 2 },
        { day: '2026-01-02', count: 1 },
      ],
      referralFunnel: { signedUp: 10, verified: 6, paid: 4 },
      revenueNgn: 359999,
      payoutVolumeNgn: 5000,
      courseCompletion: { certificatesIssued: 3, paidEnrollments: 5 },
    })
  })
})
