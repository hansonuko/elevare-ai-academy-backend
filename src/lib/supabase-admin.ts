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
 * Generates a magic-link sign-in URL for `email` — opening it in a browser completes a real
 * login as that user. This is the impersonation primitive (routes/admin/users.ts logs the
 * audit trail around this call, not inside it): there's no lighter "view as" mode to build
 * instead, short of rearchitecting every page to support a dual-identity view model.
 *
 * Heads up for whoever builds the frontend side of this: opening the returned link in a new
 * tab of the *same* browser still replaces the admin's own session cookie (it's the same
 * origin, same cookie jar) — the admin will need to log back in afterward to return to admin
 * mode. That's an accepted limitation for an internal support tool, not a bug to chase.
 */
export async function generateMagicLink(env: Env, email: string, redirectTo: string): Promise<{ actionLink: string }> {
  const res = await fetch(`${env.SUPABASE_URL}${ADMIN_API_PATH}/generate_link`, {
    method: 'POST',
    headers: adminHeaders(env),
    body: JSON.stringify({ type: 'magiclink', email, options: { redirect_to: redirectTo } }),
  })
  if (!res.ok) {
    throw new Error(`Supabase admin generateMagicLink failed (${res.status}): ${await res.text()}`)
  }
  const data = (await res.json()) as { action_link: string }
  return { actionLink: data.action_link }
}
