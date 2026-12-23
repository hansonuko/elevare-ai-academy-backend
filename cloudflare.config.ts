import { bindings, defineConfig, triggers } from 'cf/config'
import * as entrypoint from './src/index.ts' with { type: 'cf-worker' }

export default defineConfig({
  worker: {
    name: 'elevare-ai-academy-backend',
    compatibilityDate: '2026-12-16',
    entrypoint,
    triggers: [
      // Refund-window release (backend/CLAUDE.md's "Jobs" list, first item) — hourly is
      // frequent enough that a commission never sits AVAILABLE-eligible for long without
      // actually becoming available, without being wastefully frequent. The other three
      // jobs on that list (payout reconciliation, Supabase keep-alive ping, scheduled
      // export) aren't built yet — this schedule only drives the one `scheduled()` handler
      // that exists so far.
      triggers.scheduled({ schedule: '0 * * * *' }),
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
      // Not a secret — a subaccount code (e.g. "ACCT_xxx") only works when paired with the
      // account's own secret key. The founder's Paystack account serves multiple projects;
      // this routes Elevare's enrollment payments to a dedicated subaccount so settlement
      // stays separate from the other project's revenue. Passed as the `subaccount` param
      // on `/transaction/initialize`. Blank until the founder creates the subaccount in the
      // Paystack dashboard (Settings → Subaccounts) and provides the code.
      PAYSTACK_SUBACCOUNT_CODE: bindings.text(''),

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

      // App config.
      APP_BASE_URL: bindings.text('https://elevare-ai-academy-frontend.eltraining.workers.dev'),
      ADMIN_ALERT_EMAIL: bindings.text(''),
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
