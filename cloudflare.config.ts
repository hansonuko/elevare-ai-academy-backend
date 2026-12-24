import { bindings, defineConfig, triggers } from 'cf/config'
import * as entrypoint from './src/index.ts' with { type: 'cf-worker' }

// Deliberately NOT imported from src/lib/cron-schedules.ts, which is the real source of
// truth these values are copied from (src/index.ts's `scheduled()` handler imports it
// directly). A plain import of that same file from *this* file broke the dev bundler —
// `vite-plugin-cloudflare`'s dev server failed with "Failed to load url
// /src/lib/cron-schedules.ts ... Does the file exist?" the moment both the worker
// entrypoint's special `with { type: 'cf-worker' }` import graph and this file's ordinary
// Node-context import graph pulled in the same module. Same bundler-fragility class as every
// other "a module gets imported from two different graphs" issue this codebase has hit (see
// backend/CLAUDE.md's PDF-writer/postgrest-js notes) — the fix here is simpler than those:
// just don't share the import, keep these four strings in sync by hand. If you change one
// side, change the other; `src/__tests__/index.test.ts` doesn't (and can't easily) assert
// they match, so there's no test to catch drift.
const REFUND_WINDOW_RELEASE_CRON = '0 * * * *'
const PAYOUT_RECONCILIATION_CRON = '*/30 * * * *'
const SUPABASE_KEEP_ALIVE_CRON = '0 6 * * *'
const BACKUP_EXPORT_CRON = '30 6 * * *'

export default defineConfig({
  worker: {
    name: 'elevare-ai-academy-backend',
    compatibilityDate: '2026-12-16',
    entrypoint,
    triggers: [
      // All four jobs backend/CLAUDE.md's "Jobs (Cron Triggers)" list promises. Every entry
      // invokes the same `scheduled()` handler in src/index.ts, which dispatches on
      // `controller.cron` — see the comment above these constants for why the schedule
      // strings are copied here rather than imported from their source of truth.
      //
      // Refund-window release: hourly is frequent enough that a commission never sits
      // AVAILABLE-eligible for long without actually becoming available, without being
      // wastefully frequent.
      triggers.scheduled({ schedule: REFUND_WINDOW_RELEASE_CRON }),
      // Payout reconciliation: every 30 minutes — money correctness, so check meaningfully
      // more often than the other three, which are bookkeeping/safety-net jobs.
      triggers.scheduled({ schedule: PAYOUT_RECONCILIATION_CRON }),
      // Supabase keep-alive: once a day is far more than enough to stay under the free
      // tier's week-of-inactivity pause threshold.
      triggers.scheduled({ schedule: SUPABASE_KEEP_ALIVE_CRON }),
      // Scheduled backup export: once a day, off-peak, staggered a few minutes after the
      // keep-alive ping just so their logs don't interleave.
      triggers.scheduled({ schedule: BACKUP_EXPORT_CRON }),
    ],
    env: {
      // Supabase (Postgres + Auth), accessed over REST/RPC — no direct DB connection,
      // see docs/02-architecture-and-stack.md §1.
      SUPABASE_URL: bindings.text('https://inggmszfzfoksiamejhw.supabase.co'),
      SUPABASE_SERVICE_ROLE_KEY: bindings.secret(),
      // JWT verification uses the project's JWKS endpoint (SUPABASE_URL + well-known path,
      // see middleware/auth.ts) — Supabase signs tokens with ES256 asymmetric keys, not a
      // static HS256 secret, so there's no secret binding to declare here.

      // Paystack (enrollment payments + referral payouts). Webhooks are verified with this
      // same secret key — Paystack has no separate webhook-signing secret to configure, see
      // lib/paystack.ts's verifyPaystackSignature.
      PAYSTACK_SECRET_KEY: bindings.secret(),
      // Not a secret — a subaccount code only works when paired with the account's own
      // secret key. The founder's Paystack account serves multiple projects; this routes
      // Elevare's enrollment payments to a dedicated subaccount so settlement stays separate
      // from the other project's revenue. Passed as the `subaccount` param on
      // `/transaction/initialize`. Real value provided 2026-12-24.
      PAYSTACK_SUBACCOUNT_CODE: bindings.text('ACCT_ap8ams231o4jvd0'),

      // Resend (transactional email). Domain confirmed verified 2026-12-23.
      RESEND_API_KEY: bindings.secret(),
      RESEND_FROM_EMAIL: bindings.text('noreply@elevareaiacademy.online'),

      // Cloudinary (media). API key is non-sensitive on its own; the secret is what
      // actually signs upload requests.
      CLOUDINARY_CLOUD_NAME: bindings.text('nob1qkaa'),
      CLOUDINARY_API_KEY: bindings.text('118824232874481'),
      CLOUDINARY_API_SECRET: bindings.secret(),

      // Cloudflare Turnstile (bot/fraud defense on signup, login, withdrawal requests).
      TURNSTILE_SECRET_KEY: bindings.secret(),

      // App config. The canonical public URL — used to build referral signup links,
      // certificate verify links, and the Paystack checkout callback URL, so this is the one
      // binding that actually reaches end users' browsers/clipboards. Switched to the real
      // custom domain (live since 2026-12-23) from the workers.dev default — every referral
      // link generated before this fix still pointed at workers.dev (reported 2026-12-24).
      APP_BASE_URL: bindings.text('https://elevareaiacademy.online'),
      // CORS allow-list (src/index.ts) — comma-separated, no spaces. The frontend now serves
      // from three hostnames (added 2026-12-23: the apex custom domain and the staff-only
      // admin subdomain, alongside the original workers.dev URL), so a single APP_BASE_URL
      // comparison started rejecting two of the three with no Access-Control-Allow-Origin
      // header, which the browser surfaces as a generic "Failed to fetch" on every screen —
      // found live the same day. Kept separate from APP_BASE_URL itself, which still means
      // one canonical URL (used in referral links, emails) and shouldn't become a list.
      ALLOWED_ORIGINS: bindings.text(
        'https://elevare-ai-academy-frontend.eltraining.workers.dev,https://elevareaiacademy.online,https://dashsff.elevareaiacademy.online',
      ),
      // Destination for the payout-reconciliation reversal alert and the daily backup-export
      // email (src/jobs/reconcile-payouts.ts, src/jobs/export-backup.ts) — both jobs treat an
      // empty value as "not configured yet" and skip rather than erroring. A secret, not a
      // plain env var like the rest of "App config" — it's the founder's real personal inbox,
      // and both repos are public, so this one address doesn't get the same "fine to commit"
      // treatment as RESEND_FROM_EMAIL/APP_BASE_URL above it.
      ADMIN_ALERT_EMAIL: bindings.secret(),
      CRON_SECRET: bindings.secret(),

      // Business rules — read from config, never hardcoded in route/service code.
      // All confirmed by the founder as of 2026-12-23 (see docs/04-gaps-and-risks.md):
      // fee split (referrer 15% / platform 85%), refund window (14 days, kept at the
      // original default), minimum withdrawal (₦5,000), and KYC threshold (₦10,000).
      // Paystack's own transfer fee on a payout is absorbed by the platform, not deducted
      // from the referrer's withdrawal — that's a payout-calculation rule, not a numeric
      // literal, so it's not its own env var; see backend/CLAUDE.md's money rules.
      // AUTO_APPROVE_PAYOUT_CEILING_NGN remains a placeholder — the one payout number not
      // yet explicitly confirmed, see docs/04-gaps-and-risks.md.
      REFERRAL_COMMISSION_PERCENT: bindings.text('15'),
      REFUND_WINDOW_DAYS: bindings.text('14'),
      MINIMUM_WITHDRAWAL_NGN: bindings.text('5000'),
      AUTO_APPROVE_PAYOUT_CEILING_NGN: bindings.text('20000'),
      KYC_WITHDRAWAL_THRESHOLD_NGN: bindings.text('10000'),
    },
  },
})
