/**
 * Cron schedule strings, shared between `cloudflare.config.ts` (declares the triggers) and
 * `src/index.ts` (dispatches on `controller.cron` in the `scheduled()` handler) so the two
 * can never drift apart into a schedule with no matching case, or a case no schedule fires.
 */

export const REFUND_WINDOW_RELEASE_CRON = '0 * * * *'
export const PAYOUT_RECONCILIATION_CRON = '*/30 * * * *'
export const SUPABASE_KEEP_ALIVE_CRON = '0 6 * * *'
export const BACKUP_EXPORT_CRON = '30 6 * * *'
