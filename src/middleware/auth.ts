import { createMiddleware } from 'hono/factory'
import { verifyWithJwks } from 'hono/jwt'
import { HTTPException } from 'hono/http-exception'

interface SupabaseJwtPayload {
  sub: string
  email?: string
  role?: string
  user_metadata?: Record<string, unknown>
  [key: string]: unknown
}

type AuthVariables = {
  userId: string
  userRole: 'student' | 'admin' | 'super_admin'
  userName: string
}

/**
 * Verifies the Supabase-issued JWT on every protected route and attaches
 * `userId`/`userRole` to the request context. Admin-only routes should additionally
 * check `c.get('userRole')` themselves — this middleware only establishes identity, not
 * authorization (see backend/CLAUDE.md).
 *
 * Supabase signs tokens with ES256 against the project's JWKS (asymmetric signing keys,
 * Supabase's current default) — not HS256 against a static shared secret. A prior version of
 * this middleware checked HS256 against `SUPABASE_JWT_SECRET`, which rejected every real
 * token unconditionally (no secret value could have fixed that — the verification method
 * itself was wrong for this project). `verifyWithJwks` fetches the project's public keys and
 * verifies against those instead; `cf.cacheTtl` avoids re-fetching the JWKS on every request.
 *
 * `iat` validation is explicitly disabled: hono's check has no clock-skew tolerance (it's a
 * hard `now < iat` comparison, no leeway option), and real clock drift between Supabase's
 * servers and wherever this Worker runs intermittently puts a token's `iat` a second or so
 * ahead — found via repeated real-token verification during Phase 3 testing, several requests
 * in a row rejected valid tokens this way. `exp`/`nbf` (left enabled) are what actually protect
 * against a stale or not-yet-valid token being replayed; `iat` being "in the future" by a
 * second carries no real security meaning here.
 */
export const requireAuth = createMiddleware<{ Bindings: Env; Variables: AuthVariables }>(
  async (c, next) => {
    const header = c.req.header('Authorization')
    const token = header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : null

    if (!token) {
      throw new HTTPException(401, { message: 'Missing bearer token' })
    }

    let payload: SupabaseJwtPayload
    try {
      payload = (await verifyWithJwks(
        token,
        {
          jwks_uri: `${c.env.SUPABASE_URL}/auth/v1/.well-known/jwks.json`,
          allowedAlgorithms: ['ES256'],
          verification: { iat: false },
        },
        { cf: { cacheTtl: 600 } },
      )) as SupabaseJwtPayload
    } catch {
      throw new HTTPException(401, { message: 'Invalid or expired token' })
    }

    c.set('userId', payload.sub)
    // The platform role (student/admin/super_admin) lives in app_metadata, set by us —
    // never trust a role claim an end user could influence via their own user_metadata.
    const role = (payload.app_metadata as { role?: string } | undefined)?.role
    c.set('userRole', role === 'admin' || role === 'super_admin' ? role : 'student')
    // Display name only — e.g. for printing on a certificate. There's no `profiles` table
    // yet (see the Phase 2 migration's header comment), so this is the one place a name is
    // available without an extra query. User-controlled, so never used for anything
    // authorization-sensitive.
    const fullName = (payload.user_metadata as { full_name?: string } | undefined)?.full_name
    c.set('userName', fullName || payload.email || 'Elevare AI Academy student')

    await next()
  },
)

/**
 * Must run after `requireAuth`. Rejects anything but admin/super_admin — use on every
 * content-management or financial-control route.
 */
export const requireAdmin = createMiddleware<{ Bindings: Env; Variables: AuthVariables }>(
  async (c, next) => {
    const role = c.get('userRole')
    if (role !== 'admin' && role !== 'super_admin') {
      throw new HTTPException(403, { message: 'Admin access required' })
    }
    await next()
  },
)

/**
 * Must run after `requireAuth`. Stricter than `requireAdmin` — rejects a plain `admin`,
 * only `super_admin` passes. Per docs/01-blueprint.md §2's role split ("Super Admin: Admin +
 * **financial controls**, role management, platform config"), use this on routes that move
 * money outside the normal payment/payout flow — right now, just manual wallet adjustment
 * (`routes/admin/users.ts`). Existing payout-approval routes predate this distinction and
 * were deliberately left on `requireAdmin` rather than retroactively tightened here.
 */
export const requireSuperAdmin = createMiddleware<{ Bindings: Env; Variables: AuthVariables }>(
  async (c, next) => {
    const role = c.get('userRole')
    if (role !== 'super_admin') {
      throw new HTTPException(403, { message: 'Super admin access required' })
    }
    await next()
  },
)
