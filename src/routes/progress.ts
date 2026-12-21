import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { HTTPException } from 'hono/http-exception'
import { requireAuth } from '../middleware/auth'
import { getSupabaseClient } from '../lib/supabase'
import { updateLessonProgressSchema } from '../schemas/progress'
import { maybeIssueCertificate } from '../lib/certificates'

type AuthVariables = { userId: string; userRole: 'student' | 'admin' | 'super_admin'; userName: string }

// Mounted at /progress. Every write here is the student marking their own progress — never
// trusts a userId from the request body, always the authenticated subject.
export const progress = new Hono<{ Bindings: Env; Variables: AuthVariables }>()

progress.use('*', requireAuth)

progress.put(
  '/lessons/:lessonId',
  zValidator('json', updateLessonProgressSchema),
  async (c) => {
    const userId = c.get('userId')
    const lessonId = c.req.param('lessonId')
    const input = c.req.valid('json')
    const supabase = getSupabaseClient(c.env)

    const { data: lessonData, error: lessonError } = await supabase
      .from('lessons')
      .select('id, module_id, modules(course_id)')
      .eq('id', lessonId)
      .maybeSingle()

    // postgrest-js has no generated Database types wired up yet, so embedded relations come
    // back untyped (`never`) without one — assert the shape by hand instead.
    const lesson = lessonData as {
      id: string
      module_id: string
      modules: { course_id: string } | { course_id: string }[] | null
    } | null

    if (lessonError) {
      console.error(lessonError)
      throw new HTTPException(500, { message: 'Failed to load lesson' })
    }
    if (!lesson) {
      throw new HTTPException(404, { message: 'Lesson not found' })
    }

    const { data: progressRow, error: upsertError } = await supabase
      .from('lesson_progress')
      .upsert(
        {
          user_id: userId,
          lesson_id: lessonId,
          completed_at: input.completed ? new Date().toISOString() : null,
          quiz_score: input.quizScore ?? null,
        },
        { onConflict: 'user_id,lesson_id' },
      )
      .select()
      .single()

    if (upsertError) {
      console.error(upsertError)
      throw new HTTPException(500, { message: 'Failed to save progress' })
    }

    const resolvedCourseId: string | undefined = Array.isArray(lesson.modules)
      ? lesson.modules[0]?.course_id
      : lesson.modules?.course_id

    let certificate = null
    if (input.completed && resolvedCourseId) {
      certificate = await maybeIssueCertificate(
        supabase,
        c.env,
        userId,
        resolvedCourseId,
        c.get('userName'),
      )
    }

    return c.json({ progress: progressRow, certificate })
  },
)

progress.get('/courses/:courseId', async (c) => {
  const userId = c.get('userId')
  const courseId = c.req.param('courseId')
  const supabase = getSupabaseClient(c.env)

  const { data: modules } = await supabase.from('modules').select('id').eq('course_id', courseId)
  const moduleIds = (modules ?? []).map((m) => m.id)
  if (moduleIds.length === 0) {
    return c.json({ completedLessonIds: [], totalLessons: 0 })
  }

  const { data: lessons } = await supabase.from('lessons').select('id').in('module_id', moduleIds)
  const lessonIds = (lessons ?? []).map((l) => l.id)

  const { data: completed, error } = await supabase
    .from('lesson_progress')
    .select('lesson_id')
    .eq('user_id', userId)
    .in('lesson_id', lessonIds)
    .not('completed_at', 'is', null)

  if (error) {
    console.error(error)
    throw new HTTPException(500, { message: 'Failed to load progress' })
  }

  return c.json({
    completedLessonIds: (completed ?? []).map((row) => row.lesson_id),
    totalLessons: lessonIds.length,
  })
})
