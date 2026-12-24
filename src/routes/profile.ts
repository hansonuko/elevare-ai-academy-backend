import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { HTTPException } from 'hono/http-exception'
import { requireAuth } from '../middleware/auth'
import { getSupabaseClient } from '../lib/supabase'
import { isCloudinaryConfigured, uploadImageToCloudinary } from '../lib/cloudinary-upload'
import { updateProfileSchema } from '../schemas/profile'

type AuthVariables = { userId: string; userRole: 'student' | 'admin' | 'super_admin' }

const MAX_AVATAR_BYTES = 5 * 1024 * 1024
const ALLOWED_AVATAR_TYPES = ['image/jpeg', 'image/png', 'image/webp']
// Every field a student can optionally fill in — see the migration's header comment for why
// all of these are nullable/optional. Used only to compute `completionPercent` below.
const COMPLETION_FIELDS = [
  'avatar_url',
  'bio',
  'gender',
  'country',
  'state',
  'education_level',
  'phone',
  'occupation',
] as const

const SELF_PROFILE_COLUMNS =
  'avatar_url, bio, gender, country, state, education_level, phone, occupation, phone_visible_to_team'

type ProfileRow = {
  avatar_url: string | null
  bio: string | null
  gender: string | null
  country: string | null
  state: string | null
  education_level: string | null
  phone: string | null
  occupation: string | null
  phone_visible_to_team: boolean
}

function toResponse(row: ProfileRow) {
  const filled = COMPLETION_FIELDS.filter((field) => row[field] != null && row[field] !== '').length
  return {
    avatarUrl: row.avatar_url,
    bio: row.bio,
    gender: row.gender,
    country: row.country,
    state: row.state,
    educationLevel: row.education_level,
    phone: row.phone,
    occupation: row.occupation,
    phoneVisibleToTeam: row.phone_visible_to_team,
    completionPercent: Math.round((filled / COMPLETION_FIELDS.length) * 100),
  }
}

// Mounted at /profile. Every route here reads/writes only the authenticated caller's own
// row — never another user's, same principle as routes/referrals.ts. Admins get read-only
// visibility into these same columns via routes/admin/users.ts's existing detail endpoint,
// not through this file.
export const profile = new Hono<{ Bindings: Env; Variables: AuthVariables }>()

profile.use('*', requireAuth)

profile.get('/me', async (c) => {
  const userId = c.get('userId')
  const supabase = getSupabaseClient(c.env)

  const { data, error } = await supabase
    .from('profiles')
    .select(SELF_PROFILE_COLUMNS)
    .eq('id', userId)
    .maybeSingle()

  if (error) {
    console.error(error)
    throw new HTTPException(500, { message: 'Failed to load profile' })
  }
  if (!data) {
    throw new HTTPException(404, { message: 'Profile not found' })
  }

  return c.json(toResponse(data as ProfileRow))
})

profile.patch('/me', zValidator('json', updateProfileSchema), async (c) => {
  const userId = c.get('userId')
  const input = c.req.valid('json')
  const supabase = getSupabaseClient(c.env)

  const { data, error } = await supabase
    .from('profiles')
    .update({
      ...(input.bio !== undefined && { bio: input.bio }),
      ...(input.gender !== undefined && { gender: input.gender }),
      ...(input.country !== undefined && { country: input.country }),
      ...(input.state !== undefined && { state: input.state }),
      ...(input.educationLevel !== undefined && { education_level: input.educationLevel }),
      ...(input.phone !== undefined && { phone: input.phone }),
      ...(input.occupation !== undefined && { occupation: input.occupation }),
      ...(input.phoneVisibleToTeam !== undefined && { phone_visible_to_team: input.phoneVisibleToTeam }),
    })
    .eq('id', userId)
    .select(SELF_PROFILE_COLUMNS)
    .single()

  if (error) {
    console.error(error)
    throw new HTTPException(500, { message: 'Failed to update profile' })
  }

  return c.json(toResponse(data as ProfileRow))
})

profile.post('/me/avatar', async (c) => {
  const userId = c.get('userId')
  const supabase = getSupabaseClient(c.env)

  if (!isCloudinaryConfigured(c.env)) {
    throw new HTTPException(503, { message: 'Photo uploads are not configured yet' })
  }

  const form = await c.req.formData()
  const file = form.get('file')
  if (!(file instanceof File)) {
    throw new HTTPException(400, { message: 'Missing file' })
  }
  if (!ALLOWED_AVATAR_TYPES.includes(file.type)) {
    throw new HTTPException(400, { message: 'Photo must be a JPEG, PNG, or WebP image' })
  }
  if (file.size > MAX_AVATAR_BYTES) {
    throw new HTTPException(413, { message: 'Photo is larger than the 5MB limit' })
  }

  const bytes = new Uint8Array(await file.arrayBuffer())
  // Re-uploading the same publicId overwrites the previous photo — one avatar per user, no
  // orphaned old uploads piling up in Cloudinary.
  const publicId = `profile-avatars/${userId}`

  let avatarUrl: string
  try {
    avatarUrl = await uploadImageToCloudinary(c.env, {
      bytes,
      publicId,
      filename: file.name,
      contentType: file.type,
    })
  } catch (err) {
    console.error('Profile photo upload failed', err)
    throw new HTTPException(500, { message: 'Upload failed' })
  }

  const { data, error } = await supabase
    .from('profiles')
    .update({ avatar_url: avatarUrl })
    .eq('id', userId)
    .select(SELF_PROFILE_COLUMNS)
    .single()

  if (error) {
    console.error(error)
    throw new HTTPException(500, { message: 'Failed to save profile photo' })
  }

  return c.json(toResponse(data as ProfileRow))
})
