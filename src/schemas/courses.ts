import { z } from 'zod'

export const trackSchema = z.enum(['web_dev', 'app_dev', 'full_ai_stack'])

export const createCourseSchema = z.object({
  title: z.string().trim().min(2),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Use lowercase letters, numbers, and hyphens only'),
  description: z.string().trim().default(''),
  track: trackSchema,
  priceNgn: z.number().int().min(0).default(0),
})

export const updateCourseSchema = createCourseSchema.partial().extend({
  isPublished: z.boolean().optional(),
})

export const createModuleSchema = z.object({
  title: z.string().trim().min(2),
  position: z.number().int().min(0).default(0),
})

export const updateModuleSchema = createModuleSchema.partial()

export const contentTypeSchema = z.enum(['video', 'text', 'quiz'])

export const createLessonSchema = z.object({
  title: z.string().trim().min(2),
  contentType: contentTypeSchema,
  cloudinaryAssetId: z.string().trim().min(1).optional(),
  contentMd: z.string().trim().min(1).optional(),
  durationSeconds: z.number().int().min(0).optional(),
  position: z.number().int().min(0).default(0),
})

export const updateLessonSchema = createLessonSchema.partial()

export type CreateCourseInput = z.infer<typeof createCourseSchema>
export type UpdateCourseInput = z.infer<typeof updateCourseSchema>
export type CreateModuleInput = z.infer<typeof createModuleSchema>
export type UpdateModuleInput = z.infer<typeof updateModuleSchema>
export type CreateLessonInput = z.infer<typeof createLessonSchema>
export type UpdateLessonInput = z.infer<typeof updateLessonSchema>
