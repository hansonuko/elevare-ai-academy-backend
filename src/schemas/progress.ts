import { z } from 'zod'

export const updateLessonProgressSchema = z.object({
  completed: z.boolean(),
  quizScore: z.number().int().min(0).max(100).optional(),
})

export type UpdateLessonProgressInput = z.infer<typeof updateLessonProgressSchema>
