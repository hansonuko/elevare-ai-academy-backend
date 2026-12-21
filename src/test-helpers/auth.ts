import { sign } from 'hono/jwt'

export async function createTestToken(
  secret: string,
  opts: { sub?: string; role?: 'admin' | 'super_admin' | 'student' } = {},
) {
  return sign(
    {
      sub: opts.sub ?? 'user-123',
      app_metadata: opts.role && opts.role !== 'student' ? { role: opts.role } : {},
      exp: Math.floor(Date.now() / 1000) + 3600,
    },
    secret,
    'HS256',
  )
}
