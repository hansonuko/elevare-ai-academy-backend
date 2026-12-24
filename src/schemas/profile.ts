import { z } from 'zod'

export const GENDER_VALUES = ['male', 'female', 'prefer_not_to_say'] as const
export const EDUCATION_LEVEL_VALUES = [
  'elementary',
  'secondary',
  'diploma',
  'bachelors',
  'masters',
  'phd',
] as const
export const OCCUPATION_VALUES = ['student', 'employed', 'self_employed', 'job_seeking', 'other'] as const

// Every field optional — this form is never required to use the rest of the app, see the
// migration's own header comment.
export const updateProfileSchema = z.object({
  bio: z.string().max(280).optional(),
  gender: z.enum(GENDER_VALUES).optional(),
  country: z.string().min(1).max(100).optional(),
  state: z.string().min(1).max(100).optional(),
  educationLevel: z.enum(EDUCATION_LEVEL_VALUES).optional(),
  phone: z.string().min(1).max(30).optional(),
  occupation: z.enum(OCCUPATION_VALUES).optional(),
  phoneVisibleToTeam: z.boolean().optional(),
})
export type UpdateProfileInput = z.infer<typeof updateProfileSchema>
