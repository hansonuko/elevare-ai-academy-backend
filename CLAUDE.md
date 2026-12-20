# CLAUDE.md — Elevare AI Academy Backend

Cloudflare Workers API (Hono + TypeScript). Read the project root's `CLAUDE.md` and `docs/`
first — this file only covers backend-specific conventions.

## Stack & conventions
- **Runtime:** Cloudflare Workers. No Node-only APIs that aren't Workers-compatible — check
  before adding a dependency.
- **Framework:** Hono. Routes organized by domain under `src/routes/` (`auth`, `courses`,
  `referrals`, `wallet`, `payouts`, `rooms`, `admin`, `webhooks`).
- **Database:** Supabase Postgres, accessed exclusively via the Supabase JS client with the
  **service role key**, over REST — no direct Postgres connection and no Cloudflare
  Hyperdrive (deliberately dropped, see `../docs/02-architecture-and-stack.md` §1: Workers
  talk HTTP to PostgREST, there's no raw TCP connection for Hyperdrive to pool). Atomic
  multi-step operations (wallet credit + ledger write + referral status update) are
  implemented as Postgres RPC functions (`plpgsql`) and invoked via `supabase.rpc(...)` —
  this is how transactional integrity is achieved without a direct connection. The service
  role key must never be exposed to the frontend.
- **Validation:** Zod schemas per route, request and response. Mirror shapes with the
  frontend where the same data crosses the wire.
- **Auth middleware:** verify the Supabase-issued JWT on every protected route; attach
  `userId`/`role` to context. Admin-only routes additionally check `role`.

## Money & referral logic — non-negotiable rules
- **All wallet/commission math happens here, inside a single DB transaction per operation**,
  implemented as a Postgres RPC function and called via `supabase.rpc(...)`. Never split a
  "credit wallet" + "write ledger entry" into two separate client-side calls — if it needs
  to be atomic, it belongs inside one RPC function, not orchestrated from the Worker.
- **Every webhook handler is idempotent**, keyed by the provider's event/reference ID
  (store processed IDs and short-circuit on repeat delivery). Paystack retries webhooks —
  design for it.
- **Verify Paystack's webhook signature** (`x-paystack-signature` HMAC) before trusting any
  payload, on every webhook route, no exceptions.
- **Commissions post as `PENDING`**, moved to `AVAILABLE` only by the scheduled refund-window
  job — never mark a commission available at the point of payment.
- **Referral depth is one level.** Do not add any code path that pays a commission based on
  a referral's own referrals (tier 2+) — this is a deliberate legal/compliance boundary, see
  `../docs/05-security-and-compliance.md`.
- **Never store raw card numbers.** Paystack Checkout/Popup handles card capture; we only
  ever receive a reference. Bank payout details are handled via Paystack's recipient
  creation — store only the recipient code/reference Paystack gives back, not raw account
  numbers, wherever Paystack's flow allows it.
- **Fraud/self-referral checks run before a referral is marked `verified`**, not after —
  see the fraud heuristics in `../docs/05-security-and-compliance.md`.

## Jobs (Cron Triggers)
- Refund-window balance release (pending → available).
- Payout reconciliation against Paystack transfer status.
- Supabase free-tier keep-alive ping (prevents project pausing from inactivity).
- Scheduled critical-table export (backup safety net — no PITR on Supabase free tier).

## Secrets
Local dev secrets go in `.dev.vars` (gitignored, read by `wrangler dev`). Deployed secrets
are set via `wrangler secret put <NAME>` per environment. Never read a secret via
`process.env` — use the Worker's `env` binding. Never log a secret value, even at debug level.

## Commands
`pnpm dev` / `pnpm build` / `pnpm test` / `pnpm deploy` / `pnpm db:migrate` — see `README.md`.

## Before opening a PR
- Run typecheck + unit tests (Vitest/Miniflare).
- For anything touching payments/wallet: write a test for the idempotent-retry case.
- Confirm no secret, raw card data, or full bank account number appears in logs or test
  fixtures.
