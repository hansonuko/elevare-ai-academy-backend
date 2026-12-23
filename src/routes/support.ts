import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { HTTPException } from 'hono/http-exception'
import { requireAuth } from '../middleware/auth'
import { getSupabaseClient } from '../lib/supabase'
import { createTicketSchema, replyTicketSchema } from '../schemas/support'

type AuthVariables = { userId: string; userRole: 'student' | 'admin' | 'super_admin' }

// Mounted at /support — a student's own ticket queue (docs/01-blueprint.md §3.8). Every
// route here is scoped to the authenticated caller's own tickets, same discipline as
// routes/referrals.ts.
export const support = new Hono<{ Bindings: Env; Variables: AuthVariables }>()

support.use('*', requireAuth)

async function assertOwnsTicket(
  supabase: ReturnType<typeof getSupabaseClient>,
  ticketId: string,
  userId: string,
): Promise<void> {
  const { data, error } = await supabase
    .from('support_tickets')
    .select('id')
    .eq('id', ticketId)
    .eq('user_id', userId)
    .maybeSingle()

  if (error) {
    console.error(error)
    throw new HTTPException(500, { message: 'Failed to verify ticket ownership' })
  }
  if (!data) {
    throw new HTTPException(404, { message: 'Ticket not found' })
  }
}

support.get('/tickets', async (c) => {
  const userId = c.get('userId')
  const supabase = getSupabaseClient(c.env)

  const { data, error } = await supabase
    .from('support_tickets')
    .select('id, subject, status, created_at, updated_at')
    .eq('user_id', userId)
    .order('created_at', { ascending: false })

  if (error) {
    console.error(error)
    throw new HTTPException(500, { message: 'Failed to load tickets' })
  }
  return c.json(data)
})

support.post('/tickets', zValidator('json', createTicketSchema), async (c) => {
  const userId = c.get('userId')
  const { subject, body } = c.req.valid('json')
  const supabase = getSupabaseClient(c.env)

  const { data: ticket, error: ticketError } = await supabase
    .from('support_tickets')
    .insert({ user_id: userId, subject })
    .select('id, subject, status, created_at, updated_at')
    .single()

  if (ticketError) {
    console.error(ticketError)
    throw new HTTPException(500, { message: 'Failed to open ticket' })
  }

  const ticketId = (ticket as { id: string }).id
  const { error: messageError } = await supabase
    .from('support_ticket_messages')
    .insert({ ticket_id: ticketId, author_id: userId, body })

  if (messageError) {
    console.error(messageError)
    throw new HTTPException(500, { message: 'Ticket opened, but the message failed to save' })
  }

  return c.json(ticket, 201)
})

support.get('/tickets/:id', async (c) => {
  const userId = c.get('userId')
  const ticketId = c.req.param('id')
  const supabase = getSupabaseClient(c.env)

  await assertOwnsTicket(supabase, ticketId, userId)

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

// A reply to a resolved ticket reopens it — the classic support-queue expectation ("I
// thought this was done, but I still have a problem"), rather than making the student
// notice and manually flip a status they don't have write access to anyway.
support.post('/tickets/:id/messages', zValidator('json', replyTicketSchema), async (c) => {
  const userId = c.get('userId')
  const ticketId = c.req.param('id')
  const { body } = c.req.valid('json')
  const supabase = getSupabaseClient(c.env)

  await assertOwnsTicket(supabase, ticketId, userId)

  const { data, error } = await supabase
    .from('support_ticket_messages')
    .insert({ ticket_id: ticketId, author_id: userId, body })
    .select('id, author_id, body, created_at')
    .single()

  if (error) {
    console.error(error)
    throw new HTTPException(500, { message: 'Failed to send message' })
  }

  await supabase.from('support_tickets').update({ status: 'open' }).eq('id', ticketId).eq('status', 'resolved')

  return c.json(data, 201)
})
