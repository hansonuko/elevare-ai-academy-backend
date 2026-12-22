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
import {
  createQuestionSchema,
  updateQuestionSchema,
  type CreateQuestionInput,
} from '../../schemas/quiz'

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
    .select('*, modules(*, lessons(*, quiz_questions(*)))')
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

// Quiz question bank. Options get server-generated ids regardless of what the admin UI
// sends — every write here is a full replace of the question, so there's no reason to let
// the client control option identity across edits (see schemas/quiz.ts).
function questionRowFromInput(lessonId: string, input: CreateQuestionInput) {
  return {
    lesson_id: lessonId,
    question_type: input.questionType,
    prompt: input.prompt,
    options:
      input.questionType === 'multiple_choice'
        ? input.options.map((option) => ({ id: crypto.randomUUID(), ...option }))
        : null,
    correct_answer: input.questionType === 'short_answer' ? input.correctAnswer : null,
    position: input.position,
  }
}

adminCourses.post(
  '/lessons/:id/questions',
  zValidator('json', createQuestionSchema),
  async (c) => {
    const input = c.req.valid('json')
    const supabase = getSupabaseClient(c.env)
    const { data, error } = await supabase
      .from('quiz_questions')
      .insert(questionRowFromInput(c.req.param('id'), input))
      .select()
      .single()

    if (error) {
      console.error(error)
      throw new HTTPException(500, { message: 'Failed to save question' })
    }
    return c.json(data, 201)
  },
)

adminCourses.patch(
  '/questions/:id',
  zValidator('json', updateQuestionSchema),
  async (c) => {
    const input = c.req.valid('json')
    const supabase = getSupabaseClient(c.env)
    const { data: existing, error: lookupError } = await supabase
      .from('quiz_questions')
      .select('lesson_id')
      .eq('id', c.req.param('id'))
      .maybeSingle()

    if (lookupError) {
      console.error(lookupError)
      throw new HTTPException(500, { message: 'Failed to load question' })
    }
    if (!existing) {
      throw new HTTPException(404, { message: 'Question not found' })
    }

    const { data, error } = await supabase
      .from('quiz_questions')
      .update(questionRowFromInput((existing as { lesson_id: string }).lesson_id, input))
      .eq('id', c.req.param('id'))
      .select()
      .maybeSingle()

    if (error) {
      console.error(error)
      throw new HTTPException(500, { message: 'Failed to save question' })
    }
    return c.json(data)
  },
)

adminCourses.delete('/questions/:id', async (c) => {
  const supabase = getSupabaseClient(c.env)
  const { error } = await supabase.from('quiz_questions').delete().eq('id', c.req.param('id'))
  if (error) {
    console.error(error)
    throw new HTTPException(500, { message: 'Failed to delete question' })
  }
  return c.body(null, 204)
})
