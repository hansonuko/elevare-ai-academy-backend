import { getSupabaseClient } from '../lib/supabase'
import { sendEmail } from '../lib/resend'

// Mirrors docs/04-gaps-and-risks.md's backup-safety-net gap: Supabase's free tier has no
// point-in-time recovery, so this is the only thing standing between an accidental bad
// migration/delete and losing every wallet/payout/referral record. Scoped to the tables that
// hold money or identity state — course content lives in git-tracked migrations and isn't
// worth the export size.
const CRITICAL_TABLES = [
  'profiles',
  'wallets',
  'wallet_transactions',
  'payout_requests',
  'referrals',
  'enrollments',
  'audit_logs',
] as const

// Bounds the export size for an early-stage project with a handful of users — revisit with
// real pagination once any of these tables' row counts approach this.
const MAX_ROWS_PER_TABLE = 5000

function bytesToBase64(bytes: Uint8Array): string {
  // Chunked to stay well under engines' function-argument-count limits — spreading the whole
  // (potentially large) array into String.fromCharCode at once risks a stack overflow.
  const chunkSize = 0x8000
  let binary = ''
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
  }
  return btoa(binary)
}

/**
 * Scheduled backup export (backend/CLAUDE.md's "Jobs" list, fourth item). Dumps every
 * critical table to JSON and emails it to `ADMIN_ALERT_EMAIL` as an attachment — no new
 * Cloudflare/storage resource needed, and an inbox (vs. a public CDN URL, the pattern
 * `cloudinary-upload.ts` uses for certificates) is the right default home for an export that
 * contains user emails and wallet balances. Guarded like every other optional integration: a
 * no-op, not an error, when `ADMIN_ALERT_EMAIL` isn't set.
 */
export async function exportCriticalTablesBackup(env: Env): Promise<void> {
  if (!env.ADMIN_ALERT_EMAIL) {
    console.log('export_backup: skipped, ADMIN_ALERT_EMAIL not configured')
    return
  }

  const supabase = getSupabaseClient(env)
  const tables: Record<string, unknown> = {}

  for (const table of CRITICAL_TABLES) {
    const { data, error } = await supabase.from(table).select('*').limit(MAX_ROWS_PER_TABLE)
    if (error) {
      console.error(`export_backup: failed to export table "${table}"`, error)
      continue
    }
    tables[table] = data ?? []
  }

  const snapshot = JSON.stringify({ generatedAt: new Date().toISOString(), tables }, null, 2)
  const bytes = new TextEncoder().encode(snapshot)
  const dateStamp = new Date().toISOString().slice(0, 10)

  try {
    await sendEmail(env, {
      to: env.ADMIN_ALERT_EMAIL,
      subject: `Elevare AI Academy backup — ${dateStamp}`,
      html: `<p>Attached: a JSON export of ${CRITICAL_TABLES.length} critical tables as of ${dateStamp}.</p>`,
      attachments: [{ filename: `elevare-backup-${dateStamp}.json`, contentBase64: bytesToBase64(bytes) }],
    })
    console.log(`export_backup: sent (${bytes.length} bytes)`)
  } catch (err) {
    console.error('export_backup: failed to send backup email', err)
  }
}
