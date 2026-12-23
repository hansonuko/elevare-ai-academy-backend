import { beforeEach, describe, expect, it, vi } from 'vitest'
import { app } from '../../index'
import { createSupabaseMock } from '../../test-helpers/supabase-mock'

const { getSupabaseClientMock } = vi.hoisted(() => ({ getSupabaseClientMock: vi.fn() }))
vi.mock('../../lib/supabase', () => ({ getSupabaseClient: getSupabaseClientMock }))

const testEnv = {
  PAYSTACK_SECRET_KEY: 'sk_test_secret',
  REFUND_WINDOW_DAYS: '14',
  REFERRAL_COMMISSION_PERCENT: '15',
} as unknown as Env

async function signHex(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-512' },
    false,
    ['sign'],
  )
  const digest = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body))
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

const enrollmentId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
const chargeSuccessBody = JSON.stringify({
  event: 'charge.success',
  data: { id: 555, reference: `enr_${enrollmentId}_1700000000000`, amount: 5000000 },
})

beforeEach(() => {
  getSupabaseClientMock.mockReset()
})

describe('POST /webhooks/paystack', () => {
  it('rejects a request with an invalid signature', async () => {
    const res = await app.request(
      '/webhooks/paystack',
      { method: 'POST', body: chargeSuccessBody, headers: { 'x-paystack-signature': 'deadbeef' } },
      testEnv,
    )
    expect(res.status).toBe(401)
  })

  it('processes a charge.success event exactly once, then short-circuits a retried delivery', async () => {
    const signature = await signHex('sk_test_secret', chargeSuccessBody)

    // First delivery: webhook_events upsert succeeds (new row), RPC runs, then the
    // best-effort receipt-email lookups run (enrollment -> profile -> referral, none found).
    const supabase = createSupabaseMock(
      [
        { data: [{ provider: 'paystack', event_id: 'charge.success:555' }], error: null },
        { data: { user_id: 'u1', course_id: 'c1', courses: { title: 'Web Dev 101' } }, error: null },
        { data: null, error: null },
        { data: null, error: null },
      ],
      [{ data: null, error: null }],
    )
    getSupabaseClientMock.mockReturnValue(supabase)

    const firstRes = await app.request(
      '/webhooks/paystack',
      { method: 'POST', body: chargeSuccessBody, headers: { 'x-paystack-signature': signature } },
      testEnv,
    )
    expect(firstRes.status).toBe(200)
    expect(supabase.rpc).toHaveBeenCalledTimes(1)
    expect(supabase.rpc).toHaveBeenCalledWith(
      'process_paystack_payment',
      expect.objectContaining({ p_enrollment_id: enrollmentId, p_amount_paid_ngn: 50000 }),
    )

    // Retried delivery of the exact same event: webhook_events upsert ignores the duplicate
    // (empty array back), so the RPC must never be called a second time.
    const retrySupabase = createSupabaseMock([{ data: [], error: null }])
    getSupabaseClientMock.mockReturnValue(retrySupabase)

    const secondRes = await app.request(
      '/webhooks/paystack',
      { method: 'POST', body: chargeSuccessBody, headers: { 'x-paystack-signature': signature } },
      testEnv,
    )
    expect(secondRes.status).toBe(200)
    expect(await secondRes.json()).toMatchObject({ duplicate: true })
    expect(retrySupabase.rpc).not.toHaveBeenCalled()
  })

  it('ensures the referrer’s branch room once a referral it owns is paid', async () => {
    const signature = await signHex('sk_test_secret', chargeSuccessBody)

    const supabase = createSupabaseMock(
      [
        { data: [{ provider: 'paystack', event_id: 'charge.success:555' }], error: null }, // webhook_events upsert
        { data: { user_id: 'u1', course_id: 'c1', courses: { title: 'Web Dev 101' } }, error: null }, // enrollment
        { data: null, error: null }, // student profile (email) lookup
        { data: { referrer_id: 'referrer-1' }, error: null }, // paid referral lookup
        { data: null, error: null }, // referrer profile (email) lookup
      ],
      [
        { data: null, error: null }, // process_paystack_payment
        { data: 'room-1', error: null }, // ensure_referral_branch_room
      ],
    )
    getSupabaseClientMock.mockReturnValue(supabase)

    const res = await app.request(
      '/webhooks/paystack',
      { method: 'POST', body: chargeSuccessBody, headers: { 'x-paystack-signature': signature } },
      testEnv,
    )
    expect(res.status).toBe(200)
    expect(supabase.rpc).toHaveBeenCalledWith('ensure_referral_branch_room', { p_referrer_id: 'referrer-1' })
  })
})
