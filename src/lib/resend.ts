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
  input: { to: string; subject: string; html: string },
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
    }),
  })

  if (!res.ok) {
    throw new Error(`Resend send failed (${res.status}): ${await res.text()}`)
  }
}

function formatNgn(amount: number): string {
  return `₦${amount.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

export function enrollmentReceiptEmail(input: { courseTitle: string; amountNgn: number }): string {
  return `<p>Thanks for enrolling in <strong>${input.courseTitle}</strong>.</p>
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
