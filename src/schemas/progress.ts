import { z } from 'zod'

// quizScore is deliberately not accepted here anymore — quiz lessons are graded
// server-side via POST /progress/lessons/:lessonId/quiz-submit (see schemas/quiz.ts).
export const updateLessonProgressSchema = z.object({
  completed: z.boolean(),
})

export type UpdateLessonProgressInput = z.infer<typeof updateLessonProgressSchema>
