# Elevare AI Academy — Backend

API for Elevare AI Academy: auth session verification, courses/LMS logic, the referral
engine, wallet/ledger, Paystack payments & payouts, and the collaboration rooms' server-side
pieces. Runs on Cloudflare Workers.

**Status:** Phase 1 foundations — app shell, health route, JWT auth middleware, and CI are
in place. Business logic (referrals, wallet, payments) lands in later phases. See
`../docs/08-session-handoff.md` for the full current-state summary.

## Stack
- **Cloudflare Workers** + **Hono** (TypeScript) — the API framework
- **`cf` CLI** (Cloudflare's successor to Wrangler, in beta) + **Vite** — local dev, build,
  and deploy. Bindings/secrets are declared in `cloudflare.config.ts`, not a wrangler.toml.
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

## Getting started
```bash
pnpm install
cp .env.example .dev.vars    # cf reads .dev.vars for local secrets (see AGENTS.md)
pnpm dev                     # cf dev — note: don't use this to "check your work", see AGENTS.md
```

## Scripts
- `pnpm dev` — `cf dev` local server (for humans; agents should verify via lint/typecheck/test/build instead — see `AGENTS.md`)
- `pnpm build` — `cf build` (bundles via Vite)
- `pnpm typecheck` — `cf workers types && tsc` (regenerates the `Env` type from `cloudflare.config.ts`, then type-checks)
- `pnpm lint` — ESLint
- `pnpm test` — Vitest (routes tested via Hono's `app.request()`, no live server needed)
- `pnpm deploy` — `cf deploy` (also run via GitHub Actions on merge to main, once configured)

## Folder structure
```
cloudflare.config.ts   Worker name, compatibility date, entrypoint, and every binding/secret
src/
├── index.ts          App entrypoint — CORS, error handling, route mounting
├── routes/           Hono route modules (health done; auth, courses, referrals, wallet,
│                     payouts, rooms, admin, webhooks land in later phases)
├── middleware/        Auth (Supabase JWT verify) done; rate limiting lands later
├── lib/              Pure, testable logic (e.g. referral-code.ts) + external API clients
│                     (Supabase, Paystack, Resend, Cloudinary — added as each is needed)
└── __tests__/         Vitest specs, including app-level integration tests via `.request()`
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
