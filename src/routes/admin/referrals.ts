import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { requireAdmin, requireAuth } from '../../middleware/auth'
import { getSupabaseClient } from '../../lib/supabase'

type AuthVariables = { userId: string; userRole: 'student' | 'admin' | 'super_admin' }

// Mounted at /admin in src/index.ts. Admin-only fraud review queue
// (docs/05-security-and-compliance.md §2: "every flagged pair/account surfaces here").
export const adminReferrals = new Hono<{ Bindings: Env; Variables: AuthVariables }>()

adminReferrals.use('*', requireAuth, requireAdmin)

adminReferrals.get('/referrals/flagged', async (c) => {
  const supabase = getSupabaseClient(c.env)

  const { data: flagged, error } = await supabase
    .from('referrals')
    .select('id, referrer_id, referred_id, code_used, status, fraud_reason, ip, created_at')
    .eq('fraud_flag', true)
    .order('created_at', { ascending: false })

  if (error) {
    console.error(error)
    throw new HTTPException(500, { message: 'Failed to load flagged referrals' })
  }

  const rows = (flagged ?? []) as {
    id: string
    referrer_id: string
    referred_id: string
    code_used: string
    status: string
    fraud_reason: string | null
    ip: string | null
    created_at: string
  }[]

  const userIds = Array.from(new Set(rows.flatMap((r) => [r.referrer_id, r.referred_id])))
  let emailByUserId = new Map<string, string>()
  if (userIds.length > 0) {
    const { data: profileRows } = await supabase.from('profiles').select('id, email').in('id', userIds)
    emailByUserId = new Map(((profileRows ?? []) as { id: string; email: string }[]).map((p) => [p.id, p.email]))
  }

  return c.json(
    rows.map((r) => ({
      id: r.id,
      referrerEmail: emailByUserId.get(r.referrer_id) ?? null,
      referredEmail: emailByUserId.get(r.referred_id) ?? null,
      codeUsed: r.code_used,
      status: r.status,
      fraudReason: r.fraud_reason,
      ip: r.ip,
      createdAt: r.created_at,
    })),
  )
})

adminReferrals.patch('/referrals/:id/clear-fraud', async (c) => {
  const adminUserId = c.get('userId')
  const supabase = getSupabaseClient(c.env)

  const { data, error } = await supabase
    .from('referrals')
    .update({
      fraud_flag: false,
      fraud_cleared_by: adminUserId,
      fraud_cleared_at: new Date().toISOString(),
    })
    .eq('id', c.req.param('id'))
    .select()
    .maybeSingle()

  if (error) {
    console.error(error)
    throw new HTTPException(500, { message: 'Failed to clear fraud flag' })
  }
  if (!data) {
    throw new HTTPException(404, { message: 'Referral not found' })
  }
  return c.json(data)
})
