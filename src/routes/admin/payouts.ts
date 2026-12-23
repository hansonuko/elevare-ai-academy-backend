import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { HTTPException } from 'hono/http-exception'
import { requireAdmin, requireAuth } from '../../middleware/auth'
import { getSupabaseClient } from '../../lib/supabase'
import { resolvePayoutSchema } from '../../schemas/payments'
import { settleWithdrawal } from '../wallet'

type AuthVariables = { userId: string; userRole: 'student' | 'admin' | 'super_admin' }

// Mounted at /admin. The approval queue for every payout_requests row above the
// auto-approve ceiling — docs/04-gaps-and-risks.md's "dual control on large payouts".
export const adminPayouts = new Hono<{ Bindings: Env; Variables: AuthVariables }>()

adminPayouts.use('*', requireAuth, requireAdmin)

adminPayouts.get('/payouts', async (c) => {
  const supabase = getSupabaseClient(c.env)

  const { data, error } = await supabase
    .from('payout_requests')
    .select('id, user_id, amount_ngn, status, paystack_recipient_code, created_at, processed_at')
    .eq('status', 'pending')
    .order('created_at', { ascending: true })

  if (error) {
    console.error(error)
    throw new HTTPException(500, { message: 'Failed to load payout queue' })
  }

  const rows = (data ?? []) as { id: string; user_id: string; amount_ngn: number; status: string; created_at: string }[]
  const userIds = Array.from(new Set(rows.map((r) => r.user_id)))
  let emailByUserId = new Map<string, string>()
  if (userIds.length > 0) {
    const { data: profileRows } = await supabase.from('profiles').select('id, email').in('id', userIds)
    emailByUserId = new Map(((profileRows ?? []) as { id: string; email: string }[]).map((p) => [p.id, p.email]))
  }

  return c.json(
    rows.map((r) => ({
      id: r.id,
      userEmail: emailByUserId.get(r.user_id) ?? null,
      amountNgn: r.amount_ngn,
      status: r.status,
      createdAt: r.created_at,
    })),
  )
})

adminPayouts.post('/payouts/:id/approve', async (c) => {
  const adminUserId = c.get('userId')
  const requestId = c.req.param('id')
  const supabase = getSupabaseClient(c.env)

  const { data: payout, error } = await supabase
    .from('payout_requests')
    .select('id, user_id, amount_ngn, status, paystack_recipient_code')
    .eq('id', requestId)
    .maybeSingle()

  if (error) {
    console.error(error)
    throw new HTTPException(500, { message: 'Failed to load payout request' })
  }
  const row = payout as {
    id: string
    user_id: string
    amount_ngn: number
    status: string
    paystack_recipient_code: string | null
  } | null
  if (!row) {
    throw new HTTPException(404, { message: 'Payout request not found' })
  }
  if (row.status !== 'pending') {
    throw new HTTPException(409, { message: `Payout request is already ${row.status}` })
  }
  if (!row.paystack_recipient_code) {
    throw new HTTPException(500, { message: 'Payout request is missing a transfer recipient' })
  }

  await supabase.from('payout_requests').update({ status: 'admin_approved', approved_by: adminUserId }).eq('id', row.id)

  const status = await settleWithdrawal(
    supabase,
    c.env,
    row.id,
    row.paystack_recipient_code,
    row.amount_ngn,
    row.user_id,
  )

  await supabase.from('audit_logs').insert({
    actor_id: adminUserId,
    action: 'payout_approved',
    target_table: 'payout_requests',
    target_id: row.id,
    before_json: { status: 'pending' },
    after_json: { status },
  })

  return c.json({ status })
})

adminPayouts.post('/payouts/:id/reject', zValidator('json', resolvePayoutSchema), async (c) => {
  const adminUserId = c.get('userId')
  const requestId = c.req.param('id')
  const { reason } = c.req.valid('json')
  const supabase = getSupabaseClient(c.env)

  const { data: payout } = await supabase
    .from('payout_requests')
    .select('id, status')
    .eq('id', requestId)
    .maybeSingle()
  const row = payout as { id: string; status: string } | null
  if (!row) {
    throw new HTTPException(404, { message: 'Payout request not found' })
  }
  if (row.status !== 'pending') {
    throw new HTTPException(409, { message: `Payout request is already ${row.status}` })
  }

  const { error } = await supabase.rpc('resolve_withdrawal', {
    p_request_id: row.id,
    p_status: 'rejected',
  })
  if (error) {
    console.error(error)
    throw new HTTPException(500, { message: 'Failed to reject payout request' })
  }

  await supabase.from('audit_logs').insert({
    actor_id: adminUserId,
    action: 'payout_rejected',
    target_table: 'payout_requests',
    target_id: row.id,
    before_json: { status: 'pending' },
    after_json: { status: 'rejected' },
    reason: reason ?? null,
  })

  return c.json({ status: 'rejected' })
})
