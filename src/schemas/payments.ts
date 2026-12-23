import { z } from 'zod'

export const createEnrollmentSchema = z.object({
  courseId: z.string().uuid(),
})
export type CreateEnrollmentInput = z.infer<typeof createEnrollmentSchema>

export const requestWithdrawalSchema = z.object({
  amountNgn: z.number().positive(),
  accountName: z.string().min(1),
  accountNumber: z.string().min(10).max(10),
  bankCode: z.string().min(1),
})
export type RequestWithdrawalInput = z.infer<typeof requestWithdrawalSchema>

export const resolvePayoutSchema = z.object({
  reason: z.string().min(1).optional(),
})
export type ResolvePayoutInput = z.infer<typeof resolvePayoutSchema>
