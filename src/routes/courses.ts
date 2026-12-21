import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { requireAuth } from '../middleware/auth'
import { getSupabaseClient } from '../lib/supabase'

type AuthVariables = { userId: string; userRole: 'student' | 'admin' | 'super_admin' }

// Mounted at /courses. GET / is the public marketing catalog (published courses only, no
// lesson detail — docs/01-blueprint.md §3.3). GET /:slug requires auth and returns the full
// module/lesson tree for the dashboard course player. Access here is auth-only, not
// enrollment-gated — see the Phase 2 migration notes; real paywalling lands with Paystack
// Checkout in Phase 4.
export const courses = new Hono<{ Bindings: Env; Variables: AuthVariables }>()

courses.get('/', async (c) => {
  const supabase = getSupabaseClient(c.env)
  const { data, error } = await supabase
    .from('courses')
    .select('id, title, slug, description, track, price_ngn')
    .eq('is_published', true)
    .order('created_at', { ascending: true })

  if (error) {
    console.error(error)
    throw new HTTPException(500, { message: 'Failed to list courses' })
  }
  return c.json(data)
})

courses.get('/:slug', requireAuth, async (c) => {
  const supabase = getSupabaseClient(c.env)
  const { data: course, error } = await supabase
    .from('courses')
    .select(
      'id, title, slug, description, track, price_ngn, modules(id, title, position, lessons(id, title, content_type, cloudinary_asset_id, content_md, duration_seconds, position))',
    )
    .eq('slug', c.req.param('slug'))
    .eq('is_published', true)
    .maybeSingle()

  if (error) {
    console.error(error)
    throw new HTTPException(500, { message: 'Failed to load course' })
  }
  if (!course) {
    throw new HTTPException(404, { message: 'Course not found' })
  }
  return c.json(course)
})
