/**
 * Transactional email via Resend — plain fetch, no SDK (same reasoning as paystack.ts).
 * Guarded like Cloudinary/Turnstile elsewhere: every wallet-event email is best-effort and
 * never blocks or fails the operation that triggered it (see callers in routes/webhooks.ts,
 * routes/wallet.ts) — the money state change is what matters, the receipt is a nice-to-have.
 *
 * Plain inline HTML, not React Email templates (docs/01-blueprint.md §3.9's original plan) —
 * pulling in `@react-email` here risks the same CJS-transitive-dependency bundler break every
 * other library swap in this codebase has hit, for a handful of one-paragraph transactional
 * emails. Revisit if the email surface grows enough to justify the risk.
 */

export function isResendConfigured(env: Env): boolean {
  return Boolean(env.RESEND_API_KEY)
}

export async function sendEmail(
  env: Env,
  input: {
    to: string
    subject: string
    html: string
    // Base64-encoded content, same shape Resend's own API expects — used by the scheduled
    // backup export (src/jobs/export-backup.ts) to attach a JSON snapshot.
    attachments?: { filename: string; contentBase64: string }[]
  },
): Promise<void> {
  if (!isResendConfigured(env)) return

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: env.RESEND_FROM_EMAIL,
      to: input.to,
      subject: input.subject,
      html: input.html,
      attachments: input.attachments?.map((a) => ({ filename: a.filename, content: a.contentBase64 })),
    }),
  })

  if (!res.ok) {
    throw new Error(`Resend send failed (${res.status}): ${await res.text()}`)
  }
}

function formatNgn(amount: number): string {
  return `₦${amount.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

// Every email below interpolates at least one user-supplied string (a referrer's display
// name, a nudge message) — escape before embedding in HTML, same XSS discipline as anywhere
// else user content reaches a rendered surface.
function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export function enrollmentReceiptEmail(input: { courseTitle: string; amountNgn: number }): string {
  return `<p>Thanks for enrolling in <strong>${escapeHtml(input.courseTitle)}</strong>.</p>
<p>Amount paid: <strong>${formatNgn(input.amountNgn)}</strong>.</p>
<p>You now have full access to the course. See you inside.</p>`
}

export function commissionEarnedEmail(input: { amountNgn: number }): string {
  return `<p>You just earned a referral commission of <strong>${formatNgn(input.amountNgn)}</strong>.</p>
<p>It's posted as Pending in your wallet and becomes Available for withdrawal once the refund
window closes — see your dashboard for details.</p>`
}

export function withdrawalProcessedEmail(input: { amountNgn: number; status: 'paid' | 'failed' | 'rejected' }): string {
  if (input.status === 'paid') {
    return `<p>Your withdrawal of <strong>${formatNgn(input.amountNgn)}</strong> has been sent to your bank account.</p>`
  }
  return `<p>Your withdrawal request for <strong>${formatNgn(input.amountNgn)}</strong> could not be completed, and the amount has been returned to your Available balance.</p>`
}

/**
 * The referral payment-nudge feature (docs/01-blueprint.md §3.5): this email itself *is* the
 * "message" — there's no in-app inbox. `message` is the referrer's own free-text composed in
 * the dashboard; escaped like `referrerName`, since both are student-controlled.
 */
export function paymentNudgeEmail(input: { referrerName: string; message: string }): string {
  return `<p><strong>${escapeHtml(input.referrerName)}</strong> sent you a reminder about completing your
Elevare AI Academy tool-access payment:</p>
<blockquote style="border-left: 3px solid #ccc; margin: 0; padding-left: 12px; white-space: pre-wrap;">${escapeHtml(input.message)}</blockquote>`
}
