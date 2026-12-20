# Elevare AI Academy — Backend

API for Elevare AI Academy: auth session verification, courses/LMS logic, the referral
engine, wallet/ledger, Paystack payments & payouts, and the collaboration rooms' server-side
pieces. Runs on Cloudflare Workers.

**Status:** scaffold stage — no app code yet, pending founder review of the overall plan in
the sibling `docs/` and `design/` folders at the project root.

## Stack
- **Cloudflare Workers** + **Hono** (TypeScript) — the API framework
- **Supabase** (Postgres) as the database, accessed entirely via the Supabase service-role
  client over REST — no direct Postgres connection or Hyperdrive needed (see
  `../docs/02-architecture-and-stack.md` §1). Atomic multi-step operations (e.g. wallet
  credit + ledger write) are Postgres RPC functions called the same way.
- **Paystack** — Checkout (enrollment payments) + Transfers API (referral payouts)
- **Resend** + React Email — transactional email
- **Cloudinary** — signed upload/admin operations for media
- **Cloudflare Turnstile** — server-side token verification
- **Cloudflare Cron Triggers** — scheduled jobs (refund-window release, payout
  reconciliation, Supabase keep-alive ping, scheduled DB export)
- **Zod** — request/response validation

## Getting started (once scaffolded in Phase 1)
```bash
pnpm install
cp .env.example .dev.vars    # Wrangler reads .dev.vars for local secrets
pnpm dev                     # wrangler dev
```

## Scripts (planned)
- `pnpm dev` — `wrangler dev` local server
- `pnpm build` — type-check + bundle
- `pnpm test` — Vitest + Miniflare
- `pnpm deploy` — `wrangler deploy` (also run via GitHub Actions on merge to main)
- `pnpm db:migrate` — apply Supabase migrations

## Folder structure (planned)
```
src/
├── routes/          Hono route modules (auth, courses, referrals, wallet, payouts, rooms, admin, webhooks)
├── services/         Business logic (commission calc, fraud checks, payout orchestration)
├── lib/              Supabase client, Paystack client, Resend client, Cloudinary client
├── middleware/       Auth (JWT verify), rate limiting, error handling
└── jobs/             Cron-triggered scheduled handlers
migrations/           SQL migrations (see ../docs/06-database-schema.md)
```

## Security-critical reminders
See `../docs/05-security-and-compliance.md` in full. In short: verify every webhook
signature, make every money-moving handler idempotent, never log secrets or full card/bank
data, and keep all wallet math inside a single DB transaction.

## Related docs
See the project root `../docs/` for blueprint, architecture, build phases, database schema,
and security/compliance notes.

## License
Proprietary — see `LICENSE`.
