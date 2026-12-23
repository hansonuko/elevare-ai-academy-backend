import { z } from 'zod'

export const adjustWalletSchema = z.object({
  amountNgn: z.number().refine((n) => n !== 0, 'amountNgn must not be zero'),
  reason: z.string().min(1).max(500),
})
export type AdjustWalletInput = z.infer<typeof adjustWalletSchema>

export const impersonateSchema = z.object({
  reason: z.string().min(1).max(500),
})
export type ImpersonateInput = z.infer<typeof impersonateSchema>
