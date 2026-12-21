import { PostgrestClient } from '@supabase/postgrest-js'

/**
 * Service-role PostgREST client for the Worker. Talks to Postgres over PostgREST (HTTP) —
 * deliberately no Hyperdrive/raw TCP connection, see docs/02-architecture-and-stack.md §1.
 *
 * Uses `@supabase/postgrest-js` directly rather than the full `@supabase/supabase-js` SDK:
 * the Worker never needs Auth (JWTs are verified by hand in src/middleware/auth.ts),
 * Realtime, or Storage, and pulling those in broke the `cf`/`@cloudflare/vite-plugin` dev
 * bundler ("ReferenceError: exports is not defined" — one of supabase-js's transitive
 * dependencies isn't Workers-bundle-clean). `.from()` and `.rpc()` behave identically either
 * way, since supabase-js's query builder just delegates to this same package. See
 * backend/CLAUDE.md, which was updated to describe this precisely.
 *
 * Bypasses RLS entirely (service role), so every call site is responsible for its own
 * authorization (role checks via `requireAuth`/`requireAdmin`, ownership checks via `userId`).
 */
export function getSupabaseClient(env: Env): PostgrestClient {
  return new PostgrestClient(`${env.SUPABASE_URL}/rest/v1`, {
    headers: {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
    },
  })
}
