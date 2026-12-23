import { z } from 'zod'

export const sendNudgeSchema = z.object({
  message: z.string().min(1).max(1000),
})
export type SendNudgeInput = z.infer<typeof sendNudgeSchema>
