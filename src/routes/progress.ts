import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { HTTPException } from 'hono/http-exception'
import { requireAuth } from '../middleware/auth'
import { getSupabaseClient } from '../lib/supabase'
import { updateLessonProgressSchema } from '../schemas/progress'
import { submitQuizSchema } from '../schemas/quiz'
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
      .select('id, module_id, content_type, modules(course_id)')
      .eq('id', lessonId)
      .maybeSingle()

    // postgrest-js has no generated Database types wired up yet, so embedded relations come
    // back untyped (`never`) without one — assert the shape by hand instead.
    const lesson = lessonData as {
      id: string
      module_id: string
      content_type: string
      modules: { course_id: string } | { course_id: string }[] | null
    } | null

    if (lessonError) {
      console.error(lessonError)
      throw new HTTPException(500, { message: 'Failed to load lesson' })
    }
    if (!lesson) {
      throw new HTTPException(404, { message: 'Lesson not found' })
    }
    if (lesson.content_type === 'quiz') {
      throw new HTTPException(400, {
        message: 'Use POST /progress/lessons/:lessonId/quiz-submit for quiz lessons',
      })
    }

    const { data: progressRow, error: upsertError } = await supabase
      .from('lesson_progress')
      .upsert(
        {
          user_id: userId,
          lesson_id: lessonId,
          completed_at: input.completed ? new Date().toISOString() : null,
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

// Grades a quiz submission server-side — the client only ever sends selected option
// ids/answer text, never a score, so there's no client-trusted input to the score that
// feeds certificate issuance. Completing a quiz (any score) marks the lesson complete, same
// behavior as the self-entered-score placeholder it replaces; there's no pass/fail gate.
progress.post(
  '/lessons/:lessonId/quiz-submit',
  zValidator('json', submitQuizSchema),
  async (c) => {
    const userId = c.get('userId')
    const lessonId = c.req.param('lessonId')
    const input = c.req.valid('json')
    const supabase = getSupabaseClient(c.env)

    const { data: lessonData, error: lessonError } = await supabase
      .from('lessons')
      .select('id, module_id, content_type, modules(course_id)')
      .eq('id', lessonId)
      .maybeSingle()

    const lesson = lessonData as {
      id: string
      module_id: string
      content_type: string
      modules: { course_id: string } | { course_id: string }[] | null
    } | null

    if (lessonError) {
      console.error(lessonError)
      throw new HTTPException(500, { message: 'Failed to load lesson' })
    }
    if (!lesson) {
      throw new HTTPException(404, { message: 'Lesson not found' })
    }
    if (lesson.content_type !== 'quiz') {
      throw new HTTPException(400, { message: 'This lesson is not a quiz' })
    }

    const { data: questionsData, error: questionsError } = await supabase
      .from('quiz_questions')
      .select('id, question_type, options, correct_answer')
      .eq('lesson_id', lessonId)

    if (questionsError) {
      console.error(questionsError)
      throw new HTTPException(500, { message: 'Failed to load quiz questions' })
    }

    const questions = (questionsData ?? []) as {
      id: string
      question_type: 'multiple_choice' | 'short_answer'
      options: { id: string; text: string; isCorrect: boolean }[] | null
      correct_answer: string | null
    }[]

    if (questions.length === 0) {
      throw new HTTPException(400, { message: 'This quiz has no questions yet' })
    }

    const answersByQuestionId = new Map(input.answers.map((answer) => [answer.questionId, answer]))

    const results = questions.map((question) => {
      const answer = answersByQuestionId.get(question.id)

      if (question.question_type === 'multiple_choice') {
        const correctOption = question.options?.find((option) => option.isCorrect)
        return {
          questionId: question.id,
          isCorrect: Boolean(answer?.optionId && correctOption && answer.optionId === correctOption.id),
          correctOptionId: correctOption?.id,
        }
      }

      const correctAnswer = question.correct_answer ?? ''
      return {
        questionId: question.id,
        isCorrect: Boolean(
          answer?.answerText && answer.answerText.trim().toLowerCase() === correctAnswer.trim().toLowerCase(),
        ),
        correctAnswer: question.correct_answer ?? undefined,
      }
    })

    const correctCount = results.filter((result) => result.isCorrect).length
    const quizScore = Math.round((correctCount / questions.length) * 100)

    const { data: progressRow, error: upsertError } = await supabase
      .from('lesson_progress')
      .upsert(
        {
          user_id: userId,
          lesson_id: lessonId,
          completed_at: new Date().toISOString(),
          quiz_score: quizScore,
        },
        { onConflict: 'user_id,lesson_id' },
      )
      .select()
      .single()

    if (upsertError) {
      console.error(upsertError)
      throw new HTTPException(500, { message: 'Failed to save quiz result' })
    }

    const resolvedCourseId: string | undefined = Array.isArray(lesson.modules)
      ? lesson.modules[0]?.course_id
      : lesson.modules?.course_id

    let certificate = null
    if (resolvedCourseId) {
      certificate = await maybeIssueCertificate(supabase, c.env, userId, resolvedCourseId, c.get('userName'))
    }

    return c.json({ progress: progressRow, certificate, results })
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
