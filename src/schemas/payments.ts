import { z } from 'zod'

export const createEnrollmentSchema = z.object({
  courseId: z.string().uuid(),
})
export type CreateEnrollmentInput = z.infer<typeof createEnrollmentSchema>

// No `accountName` field — the backend resolves the account holder's name itself from
// Paystack's NUBAN lookup (never trusts a client-supplied name for where money is sent).
export const requestWithdrawalSchema = z.object({
  amountNgn: z.number().positive(),
  accountNumber: z.string().min(10).max(10),
  bankCode: z.string().min(1),
})
export type RequestWithdrawalInput = z.infer<typeof requestWithdrawalSchema>

export const resolveAccountSchema = z.object({
  accountNumber: z.string().min(10).max(10),
  bankCode: z.string().min(1),
})
export type ResolveAccountInput = z.infer<typeof resolveAccountSchema>

export const resolvePayoutSchema = z.object({
  reason: z.string().min(1).optional(),
})
export type ResolvePayoutInput = z.infer<typeof resolvePayoutSchema>
