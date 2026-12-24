import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { HTTPException } from 'hono/http-exception'
import { requireAdmin, requireAuth, requireSuperAdmin } from '../../middleware/auth'
import { getSupabaseClient } from '../../lib/supabase'
import { confirmUserEmail, generateMagicLink, getAuthUser, setUserBan } from '../../lib/supabase-admin'
import { adjustWalletSchema, impersonateSchema } from '../../schemas/admin-users'

type AuthVariables = { userId: string; userRole: 'student' | 'admin' | 'super_admin' }

// Mounted at /admin (docs/01-blueprint.md §3.8). Searches/reads go through `profiles`
// (PostgREST); suspend/verify-email/impersonate go through the Supabase Admin API
// (lib/supabase-admin.ts), since `auth.users` isn't reachable any other way from this
// Worker. Wallet adjustment is gated stricter than the rest of this file — see
// `requireSuperAdmin`'s own comment for why.
export const adminUsers = new Hono<{ Bindings: Env; Variables: AuthVariables }>()

adminUsers.use('*', requireAuth, requireAdmin)

// An indefinite-enough ban — GoTrue has no literal "permanent", see lib/supabase-admin.ts.
const SUSPEND_BAN_DURATION = '876000h'

function sanitizeSearchTerm(term: string): string {
  // `.or()` takes a raw PostgREST filter string — stripping comma/paren keeps a weird search
  // term from being parsed as extra filter clauses instead of a plain substring match.
  return term.replace(/[,()]/g, '')
}

adminUsers.get('/users', async (c) => {
  const search = c.req.query('search')
  const supabase = getSupabaseClient(c.env)

  let query = supabase
    .from('profiles')
    .select('id, email, full_name, referral_code, created_at')
    .order('created_at', { ascending: false })
    .limit(50)

  if (search) {
    const term = sanitizeSearchTerm(search)
    query = query.or(`email.ilike.%${term}%,full_name.ilike.%${term}%`)
  }

  const { data, error } = await query
  if (error) {
    console.error(error)
    throw new HTTPException(500, { message: 'Failed to search users' })
  }
  return c.json(data)
})

adminUsers.get('/users/:id', async (c) => {
  const userId = c.req.param('id')
  const supabase = getSupabaseClient(c.env)

  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select(
      'id, email, full_name, referral_code, created_at, avatar_url, bio, gender, country, state, education_level, phone, occupation',
    )
    .eq('id', userId)
    .maybeSingle()

  if (profileError) {
    console.error(profileError)
    throw new HTTPException(500, { message: 'Failed to load user' })
  }
  if (!profile) {
    throw new HTTPException(404, { message: 'User not found' })
  }

  const [{ data: walletRow }, { count: referralCount }, authUserResult] = await Promise.all([
    supabase
      .from('wallets')
      .select('available_balance_ngn, pending_balance_ngn, lifetime_earned_ngn')
      .eq('user_id', userId)
      .maybeSingle(),
    supabase.from('referrals').select('id', { count: 'exact', head: true }).eq('referrer_id', userId),
    getAuthUser(c.env, userId).catch((err) => {
      console.error('Failed to load auth user', err)
      return null
    }),
  ])

  const wallet = walletRow as { available_balance_ngn: number; pending_balance_ngn: number; lifetime_earned_ngn: number } | null

  return c.json({
    ...(profile as object),
    teamSize: referralCount ?? 0,
    wallet: wallet ?? { available_balance_ngn: 0, pending_balance_ngn: 0, lifetime_earned_ngn: 0 },
    role: authUserResult?.app_metadata?.role ?? 'student',
    emailConfirmedAt: authUserResult?.email_confirmed_at ?? null,
    bannedUntil: authUserResult?.banned_until ?? null,
  })
})

adminUsers.post('/users/:id/suspend', async (c) => {
  const userId = c.req.param('id')
  await setUserBan(c.env, userId, SUSPEND_BAN_DURATION)
  await writeAuditLog(c, userId, 'user_suspended')
  return c.json({ suspended: true })
})

adminUsers.post('/users/:id/unsuspend', async (c) => {
  const userId = c.req.param('id')
  await setUserBan(c.env, userId, 'none')
  await writeAuditLog(c, userId, 'user_unsuspended')
  return c.json({ suspended: false })
})

adminUsers.post('/users/:id/verify-email', async (c) => {
  const userId = c.req.param('id')
  await confirmUserEmail(c.env, userId)
  await writeAuditLog(c, userId, 'user_email_manually_verified')
  return c.json({ verified: true })
})

adminUsers.post('/users/:id/adjust-wallet', requireSuperAdmin, zValidator('json', adjustWalletSchema), async (c) => {
  const adminUserId = c.get('userId')
  const userId = c.req.param('id')
  const { amountNgn, reason } = c.req.valid('json')
  const supabase = getSupabaseClient(c.env)

  const { error } = await supabase.rpc('admin_adjust_wallet', {
    p_user_id: userId,
    p_amount_ngn: amountNgn,
    p_actor_id: adminUserId,
    p_reason: reason,
  })

  if (error) {
    const message = String((error as { message?: string }).message ?? '')
    if (message.includes('wallet not found')) {
      throw new HTTPException(404, { message: 'This user has no wallet yet' })
    }
    console.error(error)
    throw new HTTPException(500, { message: 'Failed to adjust wallet' })
  }

  return c.json({ adjusted: true })
})

adminUsers.post('/users/:id/impersonate', zValidator('json', impersonateSchema), async (c) => {
  const adminUserId = c.get('userId')
  const userId = c.req.param('id')
  const { reason } = c.req.valid('json')
  const supabase = getSupabaseClient(c.env)

  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select('email')
    .eq('id', userId)
    .maybeSingle()

  if (profileError) {
    console.error(profileError)
    throw new HTTPException(500, { message: 'Failed to load user' })
  }
  const email = (profile as { email?: string } | null)?.email
  if (!email) {
    throw new HTTPException(404, { message: 'User not found' })
  }

  let tokenHash: string
  try {
    const result = await generateMagicLink(c.env, email)
    tokenHash = result.tokenHash
  } catch (err) {
    console.error('Failed to generate impersonation link', err)
    throw new HTTPException(500, { message: 'Failed to generate impersonation link' })
  }

  await supabase.from('audit_logs').insert({
    actor_id: adminUserId,
    action: 'impersonation_started',
    target_table: 'auth.users',
    target_id: userId,
    reason,
  })

  return c.json({ tokenHash })
})

async function writeAuditLog(
  c: { get: (k: 'userId') => string; env: Env },
  targetUserId: string,
  action: string,
): Promise<void> {
  const supabase = getSupabaseClient(c.env)
  const { error } = await supabase.from('audit_logs').insert({
    actor_id: c.get('userId'),
    action,
    target_table: 'auth.users',
    target_id: targetUserId,
  })
  if (error) {
    console.error('Failed to write audit log', error)
  }
}
