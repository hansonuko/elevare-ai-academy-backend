/**
 * Supabase's GoTrue Admin API — plain `fetch`, no SDK (same reasoning as paystack.ts: one
 * provider, a handful of calls, not worth risking another CJS-transitive-dependency bundler
 * break). This is the only way to manage `auth.users` at all from this Worker:
 * `@supabase/postgrest-js` only reaches the `public` schema, and `auth.users` isn't exposed
 * through PostgREST — so admin user actions (suspend, email verification, impersonation) go
 * through `${SUPABASE_URL}/auth/v1/admin/...` directly, authenticated with the service role
 * key, never through `lib/supabase.ts`'s PostgREST client.
 *
 * **Verified against the real Supabase project (2026-12-27)**: created a throwaway test
 * account, confirmed its email, suspended/unsuspended it, generated a magic link and
 * actually followed it (confirmed a real authenticated redirect, not just that the API
 * call returned 200), then deleted the account and independently confirmed it was gone.
 * See docs/08-session-handoff.md's "Admin API smoke test" entry.
 */

const ADMIN_API_PATH = '/auth/v1/admin'

function adminHeaders(env: Env): HeadersInit {
  return {
    apikey: env.SUPABASE_SERVICE_ROLE_KEY,
    Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
    'Content-Type': 'application/json',
  }
}

export interface AuthUser {
  id: string
  email?: string
  email_confirmed_at?: string | null
  banned_until?: string | null
  app_metadata?: { role?: string }
  created_at: string
}

export async function getAuthUser(env: Env, userId: string): Promise<AuthUser> {
  const res = await fetch(`${env.SUPABASE_URL}${ADMIN_API_PATH}/users/${encodeURIComponent(userId)}`, {
    headers: adminHeaders(env),
  })
  if (!res.ok) {
    throw new Error(`Supabase admin getUser failed (${res.status}): ${await res.text()}`)
  }
  return (await res.json()) as AuthUser
}

/**
 * `banDuration` is a Postgres interval string (e.g. `'876000h'`, ~100 years — GoTrue has no
 * literal "permanent ban", so this is the practical equivalent) to suspend, or the literal
 * string `'none'` to lift an existing ban.
 */
export async function setUserBan(env: Env, userId: string, banDuration: string): Promise<void> {
  const res = await fetch(`${env.SUPABASE_URL}${ADMIN_API_PATH}/users/${encodeURIComponent(userId)}`, {
    method: 'PUT',
    headers: adminHeaders(env),
    body: JSON.stringify({ ban_duration: banDuration }),
  })
  if (!res.ok) {
    throw new Error(`Supabase admin setUserBan failed (${res.status}): ${await res.text()}`)
  }
}

export async function confirmUserEmail(env: Env, userId: string): Promise<void> {
  const res = await fetch(`${env.SUPABASE_URL}${ADMIN_API_PATH}/users/${encodeURIComponent(userId)}`, {
    method: 'PUT',
    headers: adminHeaders(env),
    body: JSON.stringify({ email_confirm: true }),
  })
  if (!res.ok) {
    throw new Error(`Supabase admin confirmUserEmail failed (${res.status}): ${await res.text()}`)
  }
}

/**
 * Generates a one-time magic-link token for `email` — this is the impersonation primitive
 * (routes/admin/users.ts logs the audit trail around this call, not inside it): there's no
 * lighter "view as" mode to build instead, short of rearchitecting every page to support a
 * dual-identity view model.
 *
 * **Returns `tokenHash`, not the raw `action_link`** — found by actually testing this
 * (docs/08-session-handoff.md's "Impersonation magic-link fix" entry): this frontend uses
 * PKCE auth (`/auth/callback?code=...`, see `exchangeCodeForSession`), but an admin-generated
 * `action_link` can only ever carry an *implicit*-flow token in its URL fragment (PKCE needs
 * a client-side code_challenge that only the original requesting browser can produce — an
 * admin generating a link out-of-band has no way to supply one). Opening that raw link
 * redirects to the app with `#access_token=...` sitting in the URL, which this app's client
 * never reads, so no session is ever established — a real, silent failure, not a hypothetical
 * one. The fix: hand the frontend `tokenHash` instead, and have it call
 * `supabase.auth.verifyOtp({ token_hash: tokenHash, type: 'magiclink' })` directly (a normal
 * API call, not a redirect) — the SDK itself completes the session from that response
 * regardless of PKCE/implicit, since there's no redirect involved at all.
 */
export async function generateMagicLink(env: Env, email: string): Promise<{ tokenHash: string }> {
  const res = await fetch(`${env.SUPABASE_URL}${ADMIN_API_PATH}/generate_link`, {
    method: 'POST',
    headers: adminHeaders(env),
    body: JSON.stringify({ type: 'magiclink', email }),
  })
  if (!res.ok) {
    throw new Error(`Supabase admin generateMagicLink failed (${res.status}): ${await res.text()}`)
  }
  const data = (await res.json()) as { hashed_token: string }
  return { tokenHash: data.hashed_token }
}
