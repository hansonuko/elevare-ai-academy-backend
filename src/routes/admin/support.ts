import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { HTTPException } from 'hono/http-exception'
import { requireAdmin, requireAuth } from '../../middleware/auth'
import { getSupabaseClient } from '../../lib/supabase'
import { replyTicketSchema, updateTicketStatusSchema } from '../../schemas/support'

type AuthVariables = { userId: string; userRole: 'student' | 'admin' | 'super_admin' }

// Mounted at /admin. The support-ticket side of the queue — "canned responses" and the SLA
// badge (docs/01-blueprint.md §3.8) are both frontend-only (a fixed list of reply templates,
// and a client-side "open > 24h" computation off `created_at`) — nothing for the backend to
// store for either.
export const adminSupport = new Hono<{ Bindings: Env; Variables: AuthVariables }>()

adminSupport.use('*', requireAuth, requireAdmin)

adminSupport.get('/support/tickets', async (c) => {
  const supabase = getSupabaseClient(c.env)
  const status = c.req.query('status')

  let query = supabase
    .from('support_tickets')
    .select('id, user_id, subject, status, created_at, updated_at')
    .order('created_at', { ascending: false })

  if (status) {
    query = query.eq('status', status)
  }

  const { data, error } = await query
  if (error) {
    console.error(error)
    throw new HTTPException(500, { message: 'Failed to load tickets' })
  }

  const rows = (data ?? []) as { id: string; user_id: string; subject: string; status: string; created_at: string; updated_at: string }[]
  const userIds = Array.from(new Set(rows.map((r) => r.user_id)))
  let emailByUserId = new Map<string, string>()
  if (userIds.length > 0) {
    const { data: profileRows } = await supabase.from('profiles').select('id, email').in('id', userIds)
    emailByUserId = new Map(((profileRows ?? []) as { id: string; email: string }[]).map((p) => [p.id, p.email]))
  }

  return c.json(
    rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      userEmail: emailByUserId.get(r.user_id) ?? null,
      subject: r.subject,
      status: r.status,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    })),
  )
})

adminSupport.get('/support/tickets/:id', async (c) => {
  const ticketId = c.req.param('id')
  const supabase = getSupabaseClient(c.env)

  const { data, error } = await supabase
    .from('support_ticket_messages')
    .select('id, author_id, body, created_at')
    .eq('ticket_id', ticketId)
    .order('created_at', { ascending: true })

  if (error) {
    console.error(error)
    throw new HTTPException(500, { message: 'Failed to load messages' })
  }
  return c.json(data)
})

adminSupport.post('/support/tickets/:id/messages', zValidator('json', replyTicketSchema), async (c) => {
  const adminUserId = c.get('userId')
  const ticketId = c.req.param('id')
  const { body } = c.req.valid('json')
  const supabase = getSupabaseClient(c.env)

  const { data, error } = await supabase
    .from('support_ticket_messages')
    .insert({ ticket_id: ticketId, author_id: adminUserId, body })
    .select('id, author_id, body, created_at')
    .single()

  if (error) {
    console.error(error)
    throw new HTTPException(500, { message: 'Failed to send reply' })
  }

  // An admin reply means someone's actively working the ticket — flip it to 'pending'
  // (awaiting the student) unless it's already been explicitly resolved.
  await supabase.from('support_tickets').update({ status: 'pending' }).eq('id', ticketId).neq('status', 'resolved')

  return c.json(data, 201)
})

adminSupport.patch('/support/tickets/:id', zValidator('json', updateTicketStatusSchema), async (c) => {
  const ticketId = c.req.param('id')
  const { status } = c.req.valid('json')
  const supabase = getSupabaseClient(c.env)

  const { data, error } = await supabase
    .from('support_tickets')
    .update({ status })
    .eq('id', ticketId)
    .select('id, subject, status, created_at, updated_at')
    .maybeSingle()

  if (error) {
    console.error(error)
    throw new HTTPException(500, { message: 'Failed to update ticket' })
  }
  if (!data) {
    throw new HTTPException(404, { message: 'Ticket not found' })
  }
  return c.json(data)
})
