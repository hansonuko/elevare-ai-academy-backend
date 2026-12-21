import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { HTTPException } from 'hono/http-exception'
import { requireAdmin, requireAuth } from '../../middleware/auth'
import { getSupabaseClient } from '../../lib/supabase'
import {
  createCourseSchema,
  createLessonSchema,
  createModuleSchema,
  updateCourseSchema,
  updateLessonSchema,
  updateModuleSchema,
} from '../../schemas/courses'

type AuthVariables = { userId: string; userRole: 'student' | 'admin' | 'super_admin' }

function failUnlessUnique(error: { code?: string; message: string } | null, what: string) {
  if (!error) return
  if (error.code === '23505') {
    throw new HTTPException(409, { message: `${what} already exists` })
  }
  console.error(error)
  throw new HTTPException(500, { message: `Failed to save ${what}` })
}

// Mounted at /admin in src/index.ts. Every route here is admin/super_admin-only content
// management — course catalog CRUD (docs/01-blueprint.md §3.8, docs/03-build-phases.md
// Phase 2). All writes go through the service-role client; RLS on these tables only governs
// direct client reads (see the Phase 2 migration).
export const adminCourses = new Hono<{ Bindings: Env; Variables: AuthVariables }>()

adminCourses.use('*', requireAuth, requireAdmin)

adminCourses.post('/courses', zValidator('json', createCourseSchema), async (c) => {
  const input = c.req.valid('json')
  const supabase = getSupabaseClient(c.env)
  const { data, error } = await supabase
    .from('courses')
    .insert({
      title: input.title,
      slug: input.slug,
      description: input.description,
      track: input.track,
      price_ngn: input.priceNgn,
    })
    .select()
    .single()

  failUnlessUnique(error, 'a course with that slug')
  return c.json(data, 201)
})

adminCourses.get('/courses', async (c) => {
  const supabase = getSupabaseClient(c.env)
  const { data, error } = await supabase
    .from('courses')
    .select('*')
    .order('created_at', { ascending: false })

  if (error) {
    console.error(error)
    throw new HTTPException(500, { message: 'Failed to list courses' })
  }
  return c.json(data)
})

adminCourses.get('/courses/:id', async (c) => {
  const supabase = getSupabaseClient(c.env)
  const { data: course, error } = await supabase
    .from('courses')
    .select('*, modules(*, lessons(*))')
    .eq('id', c.req.param('id'))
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

adminCourses.patch('/courses/:id', zValidator('json', updateCourseSchema), async (c) => {
  const input = c.req.valid('json')
  const supabase = getSupabaseClient(c.env)
  const { data, error } = await supabase
    .from('courses')
    .update({
      ...(input.title !== undefined && { title: input.title }),
      ...(input.slug !== undefined && { slug: input.slug }),
      ...(input.description !== undefined && { description: input.description }),
      ...(input.track !== undefined && { track: input.track }),
      ...(input.priceNgn !== undefined && { price_ngn: input.priceNgn }),
      ...(input.isPublished !== undefined && { is_published: input.isPublished }),
    })
    .eq('id', c.req.param('id'))
    .select()
    .maybeSingle()

  failUnlessUnique(error, 'a course with that slug')
  if (!data) {
    throw new HTTPException(404, { message: 'Course not found' })
  }
  return c.json(data)
})

adminCourses.delete('/courses/:id', async (c) => {
  const supabase = getSupabaseClient(c.env)
  const { error } = await supabase.from('courses').delete().eq('id', c.req.param('id'))
  if (error) {
    console.error(error)
    throw new HTTPException(500, { message: 'Failed to delete course' })
  }
  return c.body(null, 204)
})

adminCourses.post(
  '/courses/:id/modules',
  zValidator('json', createModuleSchema),
  async (c) => {
    const input = c.req.valid('json')
    const supabase = getSupabaseClient(c.env)
    const { data, error } = await supabase
      .from('modules')
      .insert({ course_id: c.req.param('id'), title: input.title, position: input.position })
      .select()
      .single()

    failUnlessUnique(error, 'a module')
    return c.json(data, 201)
  },
)

adminCourses.patch('/modules/:id', zValidator('json', updateModuleSchema), async (c) => {
  const input = c.req.valid('json')
  const supabase = getSupabaseClient(c.env)
  const { data, error } = await supabase
    .from('modules')
    .update({
      ...(input.title !== undefined && { title: input.title }),
      ...(input.position !== undefined && { position: input.position }),
    })
    .eq('id', c.req.param('id'))
    .select()
    .maybeSingle()

  failUnlessUnique(error, 'a module')
  if (!data) {
    throw new HTTPException(404, { message: 'Module not found' })
  }
  return c.json(data)
})

adminCourses.delete('/modules/:id', async (c) => {
  const supabase = getSupabaseClient(c.env)
  const { error } = await supabase.from('modules').delete().eq('id', c.req.param('id'))
  if (error) {
    console.error(error)
    throw new HTTPException(500, { message: 'Failed to delete module' })
  }
  return c.body(null, 204)
})

adminCourses.post(
  '/modules/:id/lessons',
  zValidator('json', createLessonSchema),
  async (c) => {
    const input = c.req.valid('json')
    const supabase = getSupabaseClient(c.env)
    const { data, error } = await supabase
      .from('lessons')
      .insert({
        module_id: c.req.param('id'),
        title: input.title,
        content_type: input.contentType,
        cloudinary_asset_id: input.cloudinaryAssetId ?? null,
        content_md: input.contentMd ?? null,
        duration_seconds: input.durationSeconds ?? null,
        position: input.position,
      })
      .select()
      .single()

    failUnlessUnique(error, 'a lesson')
    return c.json(data, 201)
  },
)

adminCourses.patch('/lessons/:id', zValidator('json', updateLessonSchema), async (c) => {
  const input = c.req.valid('json')
  const supabase = getSupabaseClient(c.env)
  const { data, error } = await supabase
    .from('lessons')
    .update({
      ...(input.title !== undefined && { title: input.title }),
      ...(input.contentType !== undefined && { content_type: input.contentType }),
      ...(input.cloudinaryAssetId !== undefined && {
        cloudinary_asset_id: input.cloudinaryAssetId,
      }),
      ...(input.contentMd !== undefined && { content_md: input.contentMd }),
      ...(input.durationSeconds !== undefined && { duration_seconds: input.durationSeconds }),
      ...(input.position !== undefined && { position: input.position }),
    })
    .eq('id', c.req.param('id'))
    .select()
    .maybeSingle()

  failUnlessUnique(error, 'a lesson')
  if (!data) {
    throw new HTTPException(404, { message: 'Lesson not found' })
  }
  return c.json(data)
})

adminCourses.delete('/lessons/:id', async (c) => {
  const supabase = getSupabaseClient(c.env)
  const { error } = await supabase.from('lessons').delete().eq('id', c.req.param('id'))
  if (error) {
    console.error(error)
    throw new HTTPException(500, { message: 'Failed to delete lesson' })
  }
  return c.body(null, 204)
})
