import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reconcilePayouts } from '../reconcile-payouts'
import { createSupabaseMock } from '../../test-helpers/supabase-mock'

const { getSupabaseClientMock } = vi.hoisted(() => ({ getSupabaseClientMock: vi.fn() }))
vi.mock('../../lib/supabase', () => ({ getSupabaseClient: getSupabaseClientMock }))

const testEnv = {
  PAYSTACK_SECRET_KEY: 'sk_test',
  ADMIN_ALERT_EMAIL: 'founder@example.com',
  RESEND_API_KEY: 'resend_test_key',
  RESEND_FROM_EMAIL: 'noreply@elevareaiacademy.online',
} as unknown as Env

const payoutRow = {
  id: 'req-1',
  user_id: 'user-1',
  amount_ngn: 8000,
  paystack_transfer_reference: 'TRF_123',
}

function mockPaystackTransferStatus(status: string) {
  return (url: string, _init: RequestInit) => {
    if (url === 'https://api.paystack.co/transfer/TRF_123') {
      return Promise.resolve({ ok: true, json: async () => ({ status: true, message: 'ok', data: { status } }) })
    }
    if (url === 'https://api.resend.com/emails') {
      return Promise.resolve({ ok: true, text: async () => '' })
    }
    throw new Error(`unexpected fetch to ${url}`)
  }
}

beforeEach(() => {
  getSupabaseClientMock.mockReset()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('reconcilePayouts', () => {
  it('marks a successfully-settled transfer as reconciled, with no reversal', async () => {
    const supabase = createSupabaseMock([
      { data: [payoutRow], error: null }, // unreconciled payouts
      { data: null, error: null }, // reconciled_at update
    ])
    getSupabaseClientMock.mockReturnValue(supabase)
    vi.stubGlobal('fetch', vi.fn(mockPaystackTransferStatus('success')))

    await reconcilePayouts(testEnv)

    expect(supabase.rpc).not.toHaveBeenCalled()
  })

  it('leaves an in-flight transfer alone to check again next run', async () => {
    const supabase = createSupabaseMock([{ data: [payoutRow], error: null }])
    getSupabaseClientMock.mockReturnValue(supabase)
    vi.stubGlobal('fetch', vi.fn(mockPaystackTransferStatus('pending')))

    await reconcilePayouts(testEnv)

    expect(supabase.rpc).not.toHaveBeenCalled()
    // Only the initial lookup -- no update, no profile lookup.
    expect(supabase.from).toHaveBeenCalledTimes(1)
  })

  it('reverses a transfer that actually failed, alerts admin, and notifies the user', async () => {
    const supabase = createSupabaseMock(
      [
        { data: [payoutRow], error: null }, // unreconciled payouts
        { data: { email: 'jane@example.com' }, error: null }, // profile lookup for notifyUser
      ],
      [{ data: null, error: null }], // reconcile_failed_transfer
    )
    getSupabaseClientMock.mockReturnValue(supabase)
    const fetchMock = vi.fn(mockPaystackTransferStatus('failed'))
    vi.stubGlobal('fetch', fetchMock)

    await reconcilePayouts(testEnv)

    expect(supabase.rpc).toHaveBeenCalledWith('reconcile_failed_transfer', { p_request_id: 'req-1' })

    const resendCalls = fetchMock.mock.calls.filter(([url]) => url === 'https://api.resend.com/emails')
    expect(resendCalls).toHaveLength(2) // admin alert + user notification

    const adminEmailBody = JSON.parse(resendCalls[0][1].body as string)
    expect(adminEmailBody.to).toBe('founder@example.com')

    const userEmailBody = JSON.parse(resendCalls[1][1].body as string)
    expect(userEmailBody.to).toBe('jane@example.com')
  })

  it('does not throw when Paystack lookup fails for one payout, and keeps going', async () => {
    const supabase = createSupabaseMock([{ data: [payoutRow], error: null }])
    getSupabaseClientMock.mockReturnValue(supabase)
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')))

    await expect(reconcilePayouts(testEnv)).resolves.toBeUndefined()
    expect(supabase.rpc).not.toHaveBeenCalled()
  })
})
