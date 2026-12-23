import { beforeEach, describe, expect, it, vi } from 'vitest'
import { app } from '../../../index'
import { createTestToken } from '../../../test-helpers/auth'
import { createSupabaseMock } from '../../../test-helpers/supabase-mock'

const { getSupabaseClientMock } = vi.hoisted(() => ({ getSupabaseClientMock: vi.fn() }))
vi.mock('../../../lib/supabase', () => ({ getSupabaseClient: getSupabaseClientMock }))

const { initiateTransferMock } = vi.hoisted(() => ({ initiateTransferMock: vi.fn() }))
vi.mock('../../../lib/paystack', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/paystack')>('../../../lib/paystack')
  return { ...actual, initiateTransfer: initiateTransferMock }
})

const testEnv = { PAYSTACK_SECRET_KEY: 'sk_test' } as unknown as Env

beforeEach(() => {
  getSupabaseClientMock.mockReset()
  initiateTransferMock.mockReset()
})

describe('POST /admin/payouts/:id/approve', () => {
  it('rejects a student', async () => {
    const token = await createTestToken({ role: 'student' })
    const res = await app.request(
      '/admin/payouts/req-1/approve',
      { method: 'POST', headers: { Authorization: `Bearer ${token}` } },
      testEnv,
    )
    expect(res.status).toBe(403)
  })

  it('approves a pending request, settles the transfer, and writes an audit log', async () => {
    initiateTransferMock.mockResolvedValue({ transferCode: 'TRF_1', status: 'success' })

    const supabase = createSupabaseMock(
      [
        { data: { id: 'req-1', user_id: 'u1', amount_ngn: 30000, status: 'pending', paystack_recipient_code: 'RCP_1' }, error: null },
        { data: null, error: null }, // status -> admin_approved update
        { data: { email: 'jane@example.com' }, error: null }, // settleWithdrawal's email lookup
        { data: null, error: null }, // audit_logs insert
      ],
      [{ data: null, error: null }], // resolve_withdrawal
    )
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken({ role: 'admin' })
    const res = await app.request(
      '/admin/payouts/req-1/approve',
      { method: 'POST', headers: { Authorization: `Bearer ${token}` } },
      testEnv,
    )

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ status: 'paid' })
    expect(initiateTransferMock).toHaveBeenCalledWith(
      testEnv,
      expect.objectContaining({ amountNgn: 30000, recipientCode: 'RCP_1' }),
    )
    expect(supabase.rpc).toHaveBeenCalledWith(
      'resolve_withdrawal',
      expect.objectContaining({ p_request_id: 'req-1', p_status: 'paid' }),
    )
  })

  it('refuses to approve a request that was already resolved', async () => {
    const supabase = createSupabaseMock([
      { data: { id: 'req-1', user_id: 'u1', amount_ngn: 30000, status: 'paid', paystack_recipient_code: 'RCP_1' }, error: null },
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken({ role: 'admin' })
    const res = await app.request(
      '/admin/payouts/req-1/approve',
      { method: 'POST', headers: { Authorization: `Bearer ${token}` } },
      testEnv,
    )
    expect(res.status).toBe(409)
    expect(initiateTransferMock).not.toHaveBeenCalled()
  })
})

describe('POST /admin/payouts/:id/reject', () => {
  it('rejects a pending request and writes an audit log', async () => {
    const supabase = createSupabaseMock(
      [
        { data: { id: 'req-1', status: 'pending' }, error: null },
        { data: null, error: null }, // audit_logs insert
      ],
      [{ data: null, error: null }], // resolve_withdrawal
    )
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken({ role: 'admin' })
    const res = await app.request(
      '/admin/payouts/req-1/reject',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'Suspected fraud' }),
      },
      testEnv,
    )

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ status: 'rejected' })
    expect(supabase.rpc).toHaveBeenCalledWith('resolve_withdrawal', expect.objectContaining({ p_request_id: 'req-1', p_status: 'rejected' }))
  })
})
