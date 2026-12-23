import { beforeEach, describe, expect, it, vi } from 'vitest'
import { app } from '../../index'
import { createTestToken } from '../../test-helpers/auth'
import { createSupabaseMock } from '../../test-helpers/supabase-mock'

const { getSupabaseClientMock } = vi.hoisted(() => ({ getSupabaseClientMock: vi.fn() }))
vi.mock('../../lib/supabase', () => ({ getSupabaseClient: getSupabaseClientMock }))

const { createTransferRecipientMock, initiateTransferMock, resolveAccountNumberMock } = vi.hoisted(() => ({
  createTransferRecipientMock: vi.fn(),
  initiateTransferMock: vi.fn(),
  resolveAccountNumberMock: vi.fn(),
}))
vi.mock('../../lib/paystack', async () => {
  const actual = await vi.importActual<typeof import('../../lib/paystack')>('../../lib/paystack')
  return {
    ...actual,
    createTransferRecipient: createTransferRecipientMock,
    initiateTransfer: initiateTransferMock,
    resolveAccountNumber: resolveAccountNumberMock,
  }
})

const testEnv = {
  PAYSTACK_SECRET_KEY: 'sk_test',
  MINIMUM_WITHDRAWAL_NGN: '5000',
  KYC_WITHDRAWAL_THRESHOLD_NGN: '10000',
  AUTO_APPROVE_PAYOUT_CEILING_NGN: '20000',
} as unknown as Env

const withdrawBody = {
  amountNgn: 8000,
  accountNumber: '0123456789',
  bankCode: '058',
}

beforeEach(() => {
  getSupabaseClientMock.mockReset()
  createTransferRecipientMock.mockReset()
  initiateTransferMock.mockReset()
  resolveAccountNumberMock.mockReset()
  resolveAccountNumberMock.mockResolvedValue({ accountName: 'Jane Student' })
})

describe('GET /wallet', () => {
  it('returns zero balances when no wallet row exists yet', async () => {
    const supabase = createSupabaseMock([{ data: null, error: null }])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken()
    const res = await app.request('/wallet', { headers: { Authorization: `Bearer ${token}` } }, testEnv)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ availableBalanceNgn: 0, pendingBalanceNgn: 0, lifetimeEarnedNgn: 0 })
  })
})

describe('GET /wallet/resolve-account', () => {
  it('resolves the account holder name for a valid account/bank pair', async () => {
    resolveAccountNumberMock.mockResolvedValue({ accountName: 'Jane Student' })

    const token = await createTestToken()
    const res = await app.request(
      '/wallet/resolve-account?accountNumber=0123456789&bankCode=058',
      { headers: { Authorization: `Bearer ${token}` } },
      testEnv,
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ accountName: 'Jane Student' })
  })

  it('400s when Paystack cannot resolve the account', async () => {
    resolveAccountNumberMock.mockRejectedValue(new Error('Paystack /bank/resolve failed: Invalid account number'))

    const token = await createTestToken()
    const res = await app.request(
      '/wallet/resolve-account?accountNumber=0000000000&bankCode=058',
      { headers: { Authorization: `Bearer ${token}` } },
      testEnv,
    )
    expect(res.status).toBe(400)
  })
})

describe('POST /wallet/withdraw', () => {
  it('rejects an amount below the minimum withdrawal', async () => {
    getSupabaseClientMock.mockReturnValue(createSupabaseMock([]))
    const token = await createTestToken()
    const res = await app.request(
      '/wallet/withdraw',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...withdrawBody, amountNgn: 1000 }),
      },
      testEnv,
    )
    expect(res.status).toBe(400)
    expect(createTransferRecipientMock).not.toHaveBeenCalled()
  })

  it('blocks a withdrawal that would cross the KYC threshold with no verification path', async () => {
    const supabase = createSupabaseMock([{ data: [{ amount_ngn: 9000 }], error: null }])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken()
    const res = await app.request(
      '/wallet/withdraw',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(withdrawBody),
      },
      testEnv,
    )
    expect(res.status).toBe(403)
    expect(createTransferRecipientMock).not.toHaveBeenCalled()
  })

  it('auto-approves and settles a withdrawal under the ceiling', async () => {
    createTransferRecipientMock.mockResolvedValue({ recipientCode: 'RCP_123' })
    initiateTransferMock.mockResolvedValue({ transferCode: 'TRF_123', status: 'success' })

    const supabase = createSupabaseMock(
      [
        { data: [{ amount_ngn: 0 }], error: null }, // prior payouts (KYC check)
        { data: null, error: null }, // status -> auto_approved update
        { data: { email: 'jane@example.com' }, error: null }, // profile lookup for email
      ],
      [
        { data: 'req-1', error: null }, // request_withdrawal
        { data: null, error: null }, // resolve_withdrawal
      ],
    )
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken()
    const res = await app.request(
      '/wallet/withdraw',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(withdrawBody),
      },
      testEnv,
    )

    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ payoutRequestId: 'req-1', autoApproved: true })
    expect(supabase.rpc).toHaveBeenNthCalledWith(
      1,
      'request_withdrawal',
      expect.objectContaining({ p_user_id: 'user-123', p_amount_ngn: 8000, p_paystack_recipient_code: 'RCP_123' }),
    )
    expect(initiateTransferMock).toHaveBeenCalledWith(
      testEnv,
      expect.objectContaining({ amountNgn: 8000, recipientCode: 'RCP_123' }),
    )
    expect(supabase.rpc).toHaveBeenNthCalledWith(
      2,
      'resolve_withdrawal',
      expect.objectContaining({ p_request_id: 'req-1', p_status: 'paid' }),
    )
  })
})
