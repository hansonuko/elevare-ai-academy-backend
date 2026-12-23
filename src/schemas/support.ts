import { z } from 'zod'

export const createTicketSchema = z.object({
  subject: z.string().min(1).max(200),
  body: z.string().min(1).max(4000),
})
export type CreateTicketInput = z.infer<typeof createTicketSchema>

export const replyTicketSchema = z.object({
  body: z.string().min(1).max(4000),
})
export type ReplyTicketInput = z.infer<typeof replyTicketSchema>

export const updateTicketStatusSchema = z.object({
  status: z.enum(['open', 'pending', 'resolved']),
})
export type UpdateTicketStatusInput = z.infer<typeof updateTicketStatusSchema>
