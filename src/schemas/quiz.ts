import { z } from 'zod'

export const questionTypeSchema = z.enum(['multiple_choice', 'short_answer'])

const optionInputSchema = z.object({
  text: z.string().trim().min(1),
  isCorrect: z.boolean(),
})

const multipleChoiceQuestionSchema = z.object({
  questionType: z.literal('multiple_choice'),
  prompt: z.string().trim().min(2),
  options: z
    .array(optionInputSchema)
    .min(2)
    .max(6)
    .refine((options) => options.filter((option) => option.isCorrect).length === 1, {
      message: 'Exactly one option must be marked correct',
    }),
  position: z.number().int().min(0).default(0),
})

const shortAnswerQuestionSchema = z.object({
  questionType: z.literal('short_answer'),
  prompt: z.string().trim().min(2),
  correctAnswer: z.string().trim().min(1),
  position: z.number().int().min(0).default(0),
})

// Full replace on update too — the admin question form always holds the complete question
// state, so there's no need for a separate partial shape (and a partial discriminated union
// is awkward in Zod anyway).
export const createQuestionSchema = z.discriminatedUnion('questionType', [
  multipleChoiceQuestionSchema,
  shortAnswerQuestionSchema,
])
export const updateQuestionSchema = createQuestionSchema

export type CreateQuestionInput = z.infer<typeof createQuestionSchema>
export type UpdateQuestionInput = z.infer<typeof updateQuestionSchema>

const quizAnswerSchema = z
  .object({
    questionId: z.string().uuid(),
    optionId: z.string().uuid().optional(),
    answerText: z.string().trim().optional(),
  })
  .refine((answer) => (answer.optionId !== undefined) !== (answer.answerText !== undefined), {
    message: 'Provide exactly one of optionId or answerText',
  })

export const submitQuizSchema = z.object({
  answers: z.array(quizAnswerSchema).min(1),
})

export type SubmitQuizInput = z.infer<typeof submitQuizSchema>
