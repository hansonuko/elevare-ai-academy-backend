import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { HTTPException } from 'hono/http-exception'
import { requireAuth } from '../middleware/auth'
import { getSupabaseClient } from '../lib/supabase'
import { requestWithdrawalSchema, resolveAccountSchema } from '../schemas/payments'
import {
  createTransferRecipient,
  initiateTransfer,
  isPaystackConfigured,
  resolveAccountNumber,
} from '../lib/paystack'
import { sendEmail, withdrawalProcessedEmail } from '../lib/resend'

type AuthVariables = { userId: string; userRole: 'student' | 'admin' | 'super_admin' }

// Mounted at /wallet. Every balance here is money a referrer has genuinely earned — see
// backend/CLAUDE.md's money rules for why every write to a balance goes through an RPC
// (request_withdrawal), never a plain .update() from this file.
export const wallet = new Hono<{ Bindings: Env; Variables: AuthVariables }>()

wallet.use('*', requireAuth)

wallet.get('/', async (c) => {
  const userId = c.get('userId')
  const supabase = getSupabaseClient(c.env)

  const { data, error } = await supabase
    .from('wallets')
    .select('available_balance_ngn, pending_balance_ngn, lifetime_earned_ngn')
    .eq('user_id', userId)
    .maybeSingle()

  if (error) {
    console.error(error)
    throw new HTTPException(500, { message: 'Failed to load wallet' })
  }

  const row = data as {
    available_balance_ngn: number
    pending_balance_ngn: number
    lifetime_earned_ngn: number
  } | null

  return c.json({
    availableBalanceNgn: row?.available_balance_ngn ?? 0,
    pendingBalanceNgn: row?.pending_balance_ngn ?? 0,
    lifetimeEarnedNgn: row?.lifetime_earned_ngn ?? 0,
  })
})

wallet.get('/transactions', async (c) => {
  const userId = c.get('userId')
  const supabase = getSupabaseClient(c.env)

  const { data: walletRow } = await supabase.from('wallets').select('id').eq('user_id', userId).maybeSingle()
  const walletId = (walletRow as { id?: string } | null)?.id
  if (!walletId) return c.json([])

  const { data, error } = await supabase
    .from('wallet_transactions')
    .select('id, type, amount_ngn, status, created_at, available_at')
    .eq('wallet_id', walletId)
    .order('created_at', { ascending: false })

  if (error) {
    console.error(error)
    throw new HTTPException(500, { message: 'Failed to load transactions' })
  }
  return c.json(data)
})

// Lets the frontend's withdrawal form fill in the account holder's name automatically once
// the student has entered a 10-digit account number and picked a bank — standard
// anti-fraud/anti-typo practice for bank transfer forms, and the account name is never
// accepted as free text from the client anywhere in this route file (see POST /withdraw
// below, which re-resolves it itself rather than trusting whatever this returned).
wallet.get('/resolve-account', zValidator('query', resolveAccountSchema), async (c) => {
  if (!isPaystackConfigured(c.env)) {
    throw new HTTPException(503, { message: 'Payouts are not configured yet' })
  }
  const { accountNumber, bankCode } = c.req.valid('query')
  try {
    const { accountName } = await resolveAccountNumber(c.env, { accountNumber, bankCode })
    return c.json({ accountName })
  } catch (err) {
    console.error('Failed to resolve bank account', err)
    throw new HTTPException(400, { message: 'Could not resolve that account number for this bank' })
  }
})

wallet.post('/withdraw', zValidator('json', requestWithdrawalSchema), async (c) => {
  if (!isPaystackConfigured(c.env)) {
    throw new HTTPException(503, { message: 'Payouts are not configured yet' })
  }

  const userId = c.get('userId')
  const input = c.req.valid('json')
  const supabase = getSupabaseClient(c.env)

  const minimumNgn = Number(c.env.MINIMUM_WITHDRAWAL_NGN)
  if (input.amountNgn < minimumNgn) {
    throw new HTTPException(400, { message: `Minimum withdrawal is ₦${minimumNgn.toLocaleString('en-NG')}` })
  }

  const kycThresholdNgn = Number(c.env.KYC_WITHDRAWAL_THRESHOLD_NGN)
  const { data: priorPayouts } = await supabase
    .from('payout_requests')
    .select('amount_ngn')
    .eq('user_id', userId)
    .eq('status', 'paid')
  const cumulativeWithdrawnNgn = ((priorPayouts ?? []) as { amount_ngn: number }[]).reduce(
    (sum, row) => sum + row.amount_ngn,
    0,
  )
  if (cumulativeWithdrawnNgn + input.amountNgn > kycThresholdNgn) {
    // No automated BVN/ID verification exists yet (docs/04-gaps-and-risks.md item 3) — this
    // is a hard stop with a clear next step, not a fake pass-through.
    throw new HTTPException(403, {
      message: 'Identity verification is required before this withdrawal can proceed. Contact support.',
    })
  }

  // Resolved here, server-side, rather than trusting a client-supplied name — the account
  // name was never part of the request body to begin with (see schemas/payments.ts).
  let accountName: string
  try {
    accountName = (await resolveAccountNumber(c.env, { accountNumber: input.accountNumber, bankCode: input.bankCode }))
      .accountName
  } catch (err) {
    console.error('Failed to resolve bank account during withdrawal', err)
    throw new HTTPException(400, { message: 'Could not resolve that account number for this bank' })
  }

  const { recipientCode } = await createTransferRecipient(c.env, {
    name: accountName,
    accountNumber: input.accountNumber,
    bankCode: input.bankCode,
  })

  const { data: requestId, error: rpcError } = await supabase.rpc('request_withdrawal', {
    p_user_id: userId,
    p_amount_ngn: input.amountNgn,
    p_paystack_recipient_code: recipientCode,
  })

  if (rpcError) {
    const message = String((rpcError as { message?: string }).message ?? '')
    if (message.includes('insufficient available balance')) {
      throw new HTTPException(400, { message: 'Insufficient available balance' })
    }
    console.error(rpcError)
    throw new HTTPException(500, { message: 'Failed to start withdrawal' })
  }

  const autoApproveCeilingNgn = Number(c.env.AUTO_APPROVE_PAYOUT_CEILING_NGN)
  if (input.amountNgn <= autoApproveCeilingNgn) {
    await supabase.from('payout_requests').update({ status: 'auto_approved' }).eq('id', requestId as string)
    await settleWithdrawal(supabase, c.env, requestId as string, recipientCode, input.amountNgn, userId)
  }

  return c.json({ payoutRequestId: requestId, autoApproved: input.amountNgn <= autoApproveCeilingNgn })
})

/**
 * Actually moves the money — called either right after an auto-approved request (above) or
 * by the admin approval route. Idempotent via `resolve_withdrawal`'s own terminal-state check.
 */
export async function settleWithdrawal(
  supabase: ReturnType<typeof getSupabaseClient>,
  env: Env,
  payoutRequestId: string,
  recipientCode: string,
  amountNgn: number,
  userId: string,
): Promise<'paid' | 'failed'> {
  let status: 'paid' | 'failed' = 'paid'
  let transferReference: string | undefined

  try {
    const transfer = await initiateTransfer(env, {
      amountNgn,
      recipientCode,
      reason: 'Elevare AI Academy referral commission withdrawal',
      reference: `wd_${payoutRequestId}`,
    })
    transferReference = transfer.transferCode
  } catch (err) {
    console.error('Paystack transfer failed', err)
    status = 'failed'
  }

  const { error } = await supabase.rpc('resolve_withdrawal', {
    p_request_id: payoutRequestId,
    p_status: status,
    p_paystack_recipient_code: recipientCode,
    p_paystack_transfer_reference: transferReference ?? null,
  })
  if (error) {
    console.error('resolve_withdrawal failed', error)
  }

  try {
    const { data: profile } = await supabase.from('profiles').select('email').eq('id', userId).maybeSingle()
    const email = (profile as { email?: string } | null)?.email
    if (email) {
      await sendEmail(env, {
        to: email,
        subject: status === 'paid' ? 'Your withdrawal is on its way' : 'Your withdrawal could not be completed',
        html: withdrawalProcessedEmail({ amountNgn, status }),
      })
    }
  } catch (err) {
    console.error('Failed to send withdrawal-processed email', err)
  }

  return status
}
