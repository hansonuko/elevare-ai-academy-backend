import { Hono } from 'hono'
import { getSupabaseClient } from '../lib/supabase'
import { verifyPaystackSignature } from '../lib/paystack'
import { commissionEarnedEmail, enrollmentReceiptEmail, sendEmail } from '../lib/resend'

// Mounted at /webhooks, public (no requireAuth — Paystack itself is the caller, trusted only
// after its HMAC signature checks out). Every handler here is idempotent per
// backend/CLAUDE.md: the `webhook_events` upsert below is the first gate, the
// `process_paystack_payment`/`claw_back_commission` RPCs are a second, independent one.
export const webhooks = new Hono<{ Bindings: Env }>()

interface PaystackChargeData {
  id: number
  reference: string
  amount: number
  customer?: { email?: string }
}
interface PaystackRefundData {
  id: number
  transaction?: { reference?: string }
  transaction_reference?: string
}
interface PaystackWebhookPayload {
  event: string
  data: PaystackChargeData | PaystackRefundData
}

const ENROLLMENT_ID_FROM_REFERENCE = /^enr_([0-9a-f-]{36})_\d+$/i

webhooks.post('/paystack', async (c) => {
  // Must read the raw text body before any JSON parsing — re-serializing a parsed body can
  // change byte-for-byte formatting and silently break signature verification.
  const rawBody = await c.req.text()
  const signature = c.req.header('x-paystack-signature')

  if (!(await verifyPaystackSignature(c.env, rawBody, signature ?? null))) {
    console.error('Paystack webhook signature verification failed')
    return c.json({ error: 'invalid signature' }, 401)
  }

  const payload = JSON.parse(rawBody) as PaystackWebhookPayload
  const supabase = getSupabaseClient(c.env)

  const eventId = `${payload.event}:${payload.data.id}`
  const { data: inserted, error: idempotencyError } = await supabase
    .from('webhook_events')
    .upsert({ provider: 'paystack', event_id: eventId }, { onConflict: 'provider,event_id', ignoreDuplicates: true })
    .select()

  if (idempotencyError) {
    console.error('Failed to record webhook idempotency key', idempotencyError)
    return c.json({ error: 'internal error' }, 500)
  }
  if (!inserted || inserted.length === 0) {
    // Already processed this exact event — Paystack retries on anything but a 200.
    return c.json({ received: true, duplicate: true })
  }

  if (payload.event === 'charge.success') {
    const data = payload.data as PaystackChargeData
    const match = ENROLLMENT_ID_FROM_REFERENCE.exec(data.reference)
    if (!match) {
      console.error('charge.success webhook with an unrecognized reference format', data.reference)
      return c.json({ received: true })
    }
    const enrollmentId = match[1]
    const amountNgn = data.amount / 100

    const { error: rpcError } = await supabase.rpc('process_paystack_payment', {
      p_enrollment_id: enrollmentId,
      p_payment_reference: data.reference,
      p_amount_paid_ngn: amountNgn,
      p_refund_window_days: Number(c.env.REFUND_WINDOW_DAYS),
      p_commission_percent: Number(c.env.REFERRAL_COMMISSION_PERCENT),
    })

    if (rpcError) {
      console.error('process_paystack_payment failed', rpcError)
      return c.json({ error: 'internal error' }, 500)
    }

    await sendReceiptEmails(supabase, c.env, enrollmentId, amountNgn)
  } else if (payload.event === 'refund.processed') {
    const data = payload.data as PaystackRefundData
    const reference = data.transaction?.reference ?? data.transaction_reference
    if (!reference) {
      console.error('refund.processed webhook with no transaction reference', data)
      return c.json({ received: true })
    }

    const { data: enrollment } = await supabase
      .from('enrollments')
      .select('id')
      .eq('payment_reference', reference)
      .maybeSingle()

    if (enrollment) {
      const { error: clawbackError } = await supabase.rpc('claw_back_commission', {
        p_enrollment_id: (enrollment as { id: string }).id,
      })
      if (clawbackError) {
        console.error('claw_back_commission failed', clawbackError)
        return c.json({ error: 'internal error' }, 500)
      }
    }
  }

  return c.json({ received: true })
})

/**
 * Best-effort, never fails the webhook itself — mirrors lib/certificates.ts's
 * tryAttachCertificatePdf pattern. The payment/commission state is already committed by the
 * time this runs; a flaky email send is not a reason to make Paystack retry the whole event.
 */
async function sendReceiptEmails(
  supabase: ReturnType<typeof getSupabaseClient>,
  env: Env,
  enrollmentId: string,
  amountNgn: number,
) {
  try {
    const { data: enrollment } = await supabase
      .from('enrollments')
      .select('user_id, course_id, courses(title)')
      .eq('id', enrollmentId)
      .maybeSingle()
    if (!enrollment) return

    const row = enrollment as { user_id: string; courses: { title?: string } | { title?: string }[] | null }
    const courseTitle = Array.isArray(row.courses) ? row.courses[0]?.title : row.courses?.title

    const { data: profile } = await supabase.from('profiles').select('email').eq('id', row.user_id).maybeSingle()
    const studentEmail = (profile as { email?: string } | null)?.email
    if (studentEmail) {
      await sendEmail(env, {
        to: studentEmail,
        subject: 'Your Elevare AI Academy enrollment is confirmed',
        html: enrollmentReceiptEmail({ courseTitle: courseTitle ?? 'your course', amountNgn }),
      })
    }

    const { data: referral } = await supabase
      .from('referrals')
      .select('referrer_id')
      .eq('referred_id', row.user_id)
      .eq('status', 'paid')
      .maybeSingle()
    const referrerId = (referral as { referrer_id?: string } | null)?.referrer_id
    if (referrerId) {
      const { data: referrerProfile } = await supabase
        .from('profiles')
        .select('email')
        .eq('id', referrerId)
        .maybeSingle()
      const referrerEmail = (referrerProfile as { email?: string } | null)?.email
      if (referrerEmail) {
        const commissionNgn = Math.round(amountNgn * (Number(env.REFERRAL_COMMISSION_PERCENT) / 100) * 100) / 100
        await sendEmail(env, {
          to: referrerEmail,
          subject: "You've earned a referral commission",
          html: commissionEarnedEmail({ amountNgn: commissionNgn }),
        })
      }

      // This referral's own `paid` transition is exactly the moment the referrer might be
      // crossing into Team Lead status for the first time (docs/01-blueprint.md §3.7) — the
      // RPC itself checks whether they actually qualify (≥1 paid referral) and no-ops
      // otherwise, so it's safe to call unconditionally here.
      const { error: roomError } = await supabase.rpc('ensure_referral_branch_room', {
        p_referrer_id: referrerId,
      })
      if (roomError) {
        console.error('ensure_referral_branch_room failed', roomError)
      }
    }
  } catch (err) {
    console.error('Failed to send Phase 4 receipt/commission emails', err)
  }
}
