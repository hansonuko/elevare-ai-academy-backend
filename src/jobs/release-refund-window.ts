import { getSupabaseClient } from '../lib/supabase'

/**
 * The refund-window cron job (backend/CLAUDE.md's "Jobs (Cron Triggers)" list, first item):
 * moves every referral commission whose refund window has closed from PENDING to AVAILABLE.
 * All the actual logic — which rows qualify, moving the money between wallet balances — lives
 * in the `release_refund_window_commissions` RPC (one set-based SQL statement, not a per-row
 * loop); this is just the Worker-side trigger for it.
 */
export async function releaseRefundWindowCommissions(env: Env): Promise<void> {
  const supabase = getSupabaseClient(env)
  const { data, error } = await supabase.rpc('release_refund_window_commissions')

  if (error) {
    console.error('release_refund_window_commissions failed', error)
    return
  }
  console.log(`release_refund_window_commissions: released ${data} commission(s)`)
}
