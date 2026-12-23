import { getSupabaseClient } from '../lib/supabase'
import { fetchTransferStatus } from '../lib/paystack'
import { sendEmail, withdrawalProcessedEmail } from '../lib/resend'

type PayoutRequestRow = {
  id: string
  user_id: string
  amount_ngn: number
  paystack_transfer_reference: string | null
}

// Paystack transfer statuses that mean "still in flight" — leave reconciled_at null and
// check again next run against the same transfer reference.
const IN_FLIGHT_STATUSES = new Set(['pending', 'otp', 'queued'])

// Bounds how many Paystack calls one run makes. Payouts resolve within minutes to hours in
// practice, so an unreconciled backlog this deep would itself be a sign something else is
// wrong, not a normal queue depth to page through.
const MAX_PAYOUTS_PER_RUN = 50

/**
 * Payout reconciliation (backend/CLAUDE.md's "Jobs" list, second item). `settleWithdrawal()`
 * (src/routes/wallet.ts) marks a payout 'paid' the moment Paystack *accepts* a transfer
 * request, not once it actually settles — Paystack transfers resolve asynchronously and can
 * still come back 'failed'/'reversed' afterwards (bad account, bank-side rejection). This job
 * is the safety net: it re-checks every 'paid'-but-unreconciled payout against Paystack's
 * real transfer status and corrects the few that didn't actually land.
 */
export async function reconcilePayouts(env: Env): Promise<void> {
  const supabase = getSupabaseClient(env)

  const { data, error } = await supabase
    .from('payout_requests')
    .select('id, user_id, amount_ngn, paystack_transfer_reference')
    .eq('status', 'paid')
    .is('reconciled_at', null)
    .not('paystack_transfer_reference', 'is', null)
    .order('created_at', { ascending: true })
    .limit(MAX_PAYOUTS_PER_RUN)

  if (error) {
    console.error('reconcile_payouts: failed to load unreconciled payouts', error)
    return
  }

  const rows = (data ?? []) as PayoutRequestRow[]
  for (const row of rows) {
    await reconcileOne(env, supabase, row)
  }
  console.log(`reconcile_payouts: checked ${rows.length} payout(s)`)
}

async function reconcileOne(
  env: Env,
  supabase: ReturnType<typeof getSupabaseClient>,
  row: PayoutRequestRow,
): Promise<void> {
  try {
    const { status } = await fetchTransferStatus(env, row.paystack_transfer_reference as string)

    if (status === 'success') {
      await supabase.from('payout_requests').update({ reconciled_at: new Date().toISOString() }).eq('id', row.id)
      return
    }

    if (IN_FLIGHT_STATUSES.has(status)) {
      return // still settling — check again next run
    }

    // 'failed' or 'reversed': the transfer didn't actually land despite Paystack having
    // accepted the initial request. Reverse it for real.
    const { error: rpcError } = await supabase.rpc('reconcile_failed_transfer', { p_request_id: row.id })
    if (rpcError) {
      console.error(`reconcile_payouts: failed to reverse payout ${row.id}`, rpcError)
      return
    }

    console.error(
      `reconcile_payouts: payout ${row.id} (₦${row.amount_ngn}) actually resolved to "${status}" after being ` +
        'marked paid — reversed back to the user\'s available balance',
    )
    await alertAdmin(env, row, status)
    await notifyUser(env, supabase, row)
  } catch (err) {
    console.error(`reconcile_payouts: failed to check payout ${row.id}`, err)
  }
}

async function alertAdmin(env: Env, row: PayoutRequestRow, paystackStatus: string): Promise<void> {
  if (!env.ADMIN_ALERT_EMAIL) return
  try {
    await sendEmail(env, {
      to: env.ADMIN_ALERT_EMAIL,
      subject: 'Payout reversed after reconciliation',
      html: `<p>Payout request <strong>${row.id}</strong> (₦${row.amount_ngn.toLocaleString('en-NG')}) was marked
paid but Paystack's transfer actually resolved to <strong>${paystackStatus}</strong>. It has been reversed back to
the user's available balance automatically — no action needed unless this keeps happening for the same
recipient.</p>`,
    })
  } catch (err) {
    console.error('reconcile_payouts: failed to send admin alert', err)
  }
}

async function notifyUser(
  env: Env,
  supabase: ReturnType<typeof getSupabaseClient>,
  row: PayoutRequestRow,
): Promise<void> {
  try {
    const { data: profile } = await supabase.from('profiles').select('email').eq('id', row.user_id).maybeSingle()
    const email = (profile as { email?: string } | null)?.email
    if (!email) return
    await sendEmail(env, {
      to: email,
      subject: 'Your withdrawal could not be completed',
      html: withdrawalProcessedEmail({ amountNgn: row.amount_ngn, status: 'failed' }),
    })
  } catch (err) {
    console.error('reconcile_payouts: failed to send user notification', err)
  }
}
