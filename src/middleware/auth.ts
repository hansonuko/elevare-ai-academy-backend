import { createMiddleware } from 'hono/factory'
import { verify } from 'hono/jwt'
import { HTTPException } from 'hono/http-exception'

interface SupabaseJwtPayload {
  sub: string
  role?: string
  user_metadata?: Record<string, unknown>
  [key: string]: unknown
}

type AuthVariables = {
  userId: string
  userRole: 'student' | 'admin' | 'super_admin'
}

/**
 * Verifies the Supabase-issued JWT on every protected route and attaches
 * `userId`/`userRole` to the request context. Admin-only routes should additionally
 * check `c.get('userRole')` themselves — this middleware only establishes identity, not
 * authorization (see backend/CLAUDE.md).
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
      payload = (await verify(token, c.env.SUPABASE_JWT_SECRET, 'HS256')) as SupabaseJwtPayload
    } catch {
      throw new HTTPException(401, { message: 'Invalid or expired token' })
    }

    c.set('userId', payload.sub)
    // The platform role (student/admin/super_admin) lives in app_metadata, set by us —
    // never trust a role claim an end user could influence via their own user_metadata.
    const role = (payload.app_metadata as { role?: string } | undefined)?.role
    c.set('userRole', role === 'admin' || role === 'super_admin' ? role : 'student')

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
