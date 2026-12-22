import { bindings, defineConfig } from 'cf/config'
import * as entrypoint from './src/index.ts' with { type: 'cf-worker' }

export default defineConfig({
  worker: {
    name: 'elevare-ai-academy-backend',
    compatibilityDate: '2026-12-16',
    entrypoint,
    env: {
      // Supabase (Postgres + Auth), accessed over REST/RPC — no direct DB connection,
      // see docs/02-architecture-and-stack.md §1.
      SUPABASE_URL: bindings.text('https://inggmszfzfoksiamejhw.supabase.co'),
      SUPABASE_SERVICE_ROLE_KEY: bindings.secret(),
      // JWT verification uses the project's JWKS endpoint (SUPABASE_URL + well-known path,
      // see middleware/auth.ts) — Supabase signs tokens with ES256 asymmetric keys, not a
      // static HS256 secret, so there's no secret binding to declare here.

      // Paystack (enrollment payments + referral payouts).
      PAYSTACK_SECRET_KEY: bindings.secret(),
      PAYSTACK_WEBHOOK_SECRET: bindings.secret(),

      // Resend (transactional email).
      RESEND_API_KEY: bindings.secret(),
      RESEND_FROM_EMAIL: bindings.text('noreply@elevare.ai'),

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
      // See docs/04-gaps-and-risks.md for why these are still open product decisions;
      // the defaults below are placeholders until the founder confirms real values.
      REFERRAL_COMMISSION_PERCENT: bindings.text('10'),
      REFUND_WINDOW_DAYS: bindings.text('14'),
      AUTO_APPROVE_PAYOUT_CEILING_NGN: bindings.text('20000'),
      KYC_WITHDRAWAL_THRESHOLD_NGN: bindings.text('200000'),
    },
  },
})
