import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { HTTPException } from 'hono/http-exception'
import { requireAuth } from '../middleware/auth'
import { getSupabaseClient } from '../lib/supabase'
import { createEnrollmentSchema } from '../schemas/payments'
import { initializeTransaction, isPaystackConfigured, verifyTransaction } from '../lib/paystack'

type AuthVariables = { userId: string; userRole: 'student' | 'admin' | 'super_admin' }

// Mounted at /enrollments. Starts a Paystack Checkout for a course — the webhook
// (routes/webhooks.ts) is the only thing that ever marks an enrollment `paid`; this route
// only gets the user to Paystack's hosted page. See backend/CLAUDE.md's money rules.
export const enrollments = new Hono<{ Bindings: Env; Variables: AuthVariables }>()

enrollments.use('*', requireAuth)

enrollments.get('/me', async (c) => {
  const userId = c.get('userId')
  const supabase = getSupabaseClient(c.env)

  const { data, error } = await supabase
    .from('enrollments')
    .select('id, course_id, status, amount_paid_ngn, paid_at, courses(title, slug)')
    .eq('user_id', userId)

  if (error) {
    console.error(error)
    throw new HTTPException(500, { message: 'Failed to load enrollments' })
  }
  return c.json(data)
})

enrollments.post('/', zValidator('json', createEnrollmentSchema), async (c) => {
  if (!isPaystackConfigured(c.env)) {
    throw new HTTPException(503, { message: 'Payments are not configured yet' })
  }

  const userId = c.get('userId')
  const { courseId } = c.req.valid('json')
  const supabase = getSupabaseClient(c.env)

  const { data: course, error: courseError } = await supabase
    .from('courses')
    .select('id, title, price_ngn, is_published')
    .eq('id', courseId)
    .maybeSingle()

  if (courseError) {
    console.error(courseError)
    throw new HTTPException(500, { message: 'Failed to load course' })
  }
  if (!course || !(course as { is_published: boolean }).is_published) {
    throw new HTTPException(404, { message: 'Course not found' })
  }
  const courseRow = course as { id: string; title: string; price_ngn: number }
  if (courseRow.price_ngn <= 0) {
    throw new HTTPException(400, { message: 'This course does not require payment' })
  }

  const { data: profile } = await supabase.from('profiles').select('email').eq('id', userId).maybeSingle()
  const email = (profile as { email?: string } | null)?.email
  if (!email) {
    throw new HTTPException(500, { message: 'Could not resolve account email' })
  }

  // Re-use an existing pending/paid enrollment row rather than violating the (user_id,
  // course_id) unique constraint — a user re-starting checkout after an abandoned attempt
  // should get a fresh Paystack transaction against the same enrollment row, not a new one.
  const { data: existing } = await supabase
    .from('enrollments')
    .select('id, status')
    .eq('user_id', userId)
    .eq('course_id', courseId)
    .maybeSingle()

  if ((existing as { status?: string } | null)?.status === 'paid') {
    throw new HTTPException(409, { message: 'Already enrolled in this course' })
  }

  let enrollmentId = (existing as { id?: string } | null)?.id
  if (!enrollmentId) {
    const { data: created, error: createError } = await supabase
      .from('enrollments')
      .insert({ user_id: userId, course_id: courseId, status: 'pending' })
      .select('id')
      .single()
    if (createError) {
      console.error(createError)
      throw new HTTPException(500, { message: 'Failed to start enrollment' })
    }
    enrollmentId = (created as { id: string }).id
  }

  const reference = `enr_${enrollmentId}_${Date.now()}`
  const checkout = await initializeTransaction(c.env, {
    email,
    amountNgn: courseRow.price_ngn,
    reference,
    callbackUrl: `${c.env.APP_BASE_URL}/dashboard/checkout/callback?enrollmentId=${enrollmentId}`,
  })

  return c.json({
    enrollmentId,
    authorizationUrl: checkout.authorizationUrl,
    reference: checkout.reference,
  })
})

// Lets the frontend's post-checkout return page show an immediate result without waiting on
// the webhook — the webhook remains the only thing that actually credits anything; this is
// read-only against Paystack's own verify endpoint.
enrollments.get('/verify/:reference', async (c) => {
  if (!isPaystackConfigured(c.env)) {
    throw new HTTPException(503, { message: 'Payments are not configured yet' })
  }
  const result = await verifyTransaction(c.env, c.req.param('reference'))
  return c.json(result)
})
