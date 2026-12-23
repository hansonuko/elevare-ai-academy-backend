import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { requireAuth } from '../middleware/auth'
import { getSupabaseClient } from '../lib/supabase'

type AuthVariables = { userId: string; userRole: 'student' | 'admin' | 'super_admin' }

type QuizOptionRow = { id: string; text: string; isCorrect: boolean }
type QuizQuestionRow = {
  id: string
  question_type: 'multiple_choice' | 'short_answer'
  prompt: string
  options: QuizOptionRow[] | null
  position: number
}
type LessonRow = {
  id: string
  title: string
  content_type: string
  cloudinary_asset_id: string | null
  content_md: string | null
  duration_seconds: number | null
  position: number
  quiz_questions: QuizQuestionRow[] | null
}
type ModuleRow = { id: string; title: string; position: number; lessons: LessonRow[] }
type CourseRow = {
  id: string
  title: string
  slug: string
  description: string
  track: string
  price_ngn: number
  modules: ModuleRow[]
}

// Strips `isCorrect` out of every quiz option before it ever reaches the student — the
// correct answer must never leave the Worker for a quiz lesson's read path. See the Phase
// 2 quiz migration's header comment for why this can't be solved with an RLS policy instead.
function sanitizeCourseForStudent(course: CourseRow) {
  return {
    ...course,
    modules: course.modules.map((module) => ({
      ...module,
      lessons: module.lessons.map((lesson) => ({
        ...lesson,
        quiz_questions: (lesson.quiz_questions ?? []).map((question) => ({
          id: question.id,
          question_type: question.question_type,
          prompt: question.prompt,
          position: question.position,
          options: question.options?.map(({ id, text }) => ({ id, text })) ?? null,
        })),
      })),
    })),
  }
}

// Mounted at /courses. GET / is the public marketing catalog (published courses only, no
// lesson detail — docs/01-blueprint.md §3.3). GET /:slug requires auth and returns the full
// module/lesson tree for the dashboard course player — gated by a paid enrollment for any
// course with a non-zero price (Phase 2 shipped auth-only access on purpose, with real
// paywalling deferred to Phase 4's Paystack Checkout; this is that gate). A free
// (`price_ngn = 0`) course stays auth-only, no enrollment row required.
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
  const userId = c.get('userId')
  const supabase = getSupabaseClient(c.env)
  const { data: course, error } = await supabase
    .from('courses')
    .select(
      'id, title, slug, description, track, price_ngn, modules(id, title, position, lessons(id, title, content_type, cloudinary_asset_id, content_md, duration_seconds, position, quiz_questions(id, question_type, prompt, options, position)))',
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

  const courseRow = course as unknown as CourseRow
  if (courseRow.price_ngn > 0) {
    const { data: enrollment } = await supabase
      .from('enrollments')
      .select('status')
      .eq('user_id', userId)
      .eq('course_id', courseRow.id)
      .maybeSingle()

    if ((enrollment as { status?: string } | null)?.status !== 'paid') {
      return c.json(
        {
          error: 'payment_required',
          courseId: courseRow.id,
          title: courseRow.title,
          priceNgn: courseRow.price_ngn,
        },
        402,
      )
    }
  }

  return c.json(sanitizeCourseForStudent(courseRow))
})
