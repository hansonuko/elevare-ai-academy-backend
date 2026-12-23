/**
 * Paystack REST client — plain `fetch`, no SDK. Paystack doesn't ship an official
 * Workers-clean SDK, and every lib this project has pulled in for a single-vendor API
 * (`@supabase/supabase-js`, `pdf-lib`) has hit the same CJS-transitive-dependency bundler
 * break — not worth risking again for a handful of REST calls. See backend/CLAUDE.md.
 *
 * Money rule: Elevare never touches a raw card/bank number — Checkout's `authorization_url`
 * hosts card capture, and transfer recipients are created from the account number the user
 * types once, immediately exchanged for a `recipient_code`, never stored ourselves.
 */

const PAYSTACK_BASE_URL = 'https://api.paystack.co'

export function isPaystackConfigured(env: Env): boolean {
  return Boolean(env.PAYSTACK_SECRET_KEY)
}

async function paystackRequest<T>(
  env: Env,
  path: string,
  init?: { method?: string; body?: unknown },
): Promise<T> {
  const res = await fetch(`${PAYSTACK_BASE_URL}${path}`, {
    method: init?.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${env.PAYSTACK_SECRET_KEY}`,
      'Content-Type': 'application/json',
    },
    body: init?.body ? JSON.stringify(init.body) : undefined,
  })

  const json = (await res.json()) as { status: boolean; message: string; data: T }
  if (!res.ok || !json.status) {
    throw new Error(`Paystack ${path} failed: ${json.message ?? res.status}`)
  }
  return json.data
}

/**
 * Hex-HMAC-SHA512 of the raw webhook request body, using the account's **secret key** —
 * Paystack's own signature scheme
 * (https://paystack.com/docs/payments/webhooks/#verifying-webhook-signature). Unlike some
 * other payment providers, Paystack has no separate "webhook signing secret" to generate or
 * copy from the dashboard — the secret key itself is the HMAC key, for both authenticating
 * API requests and verifying webhooks. (An earlier version of this function took a distinct
 * `PAYSTACK_WEBHOOK_SECRET` binding that doesn't correspond to anything in Paystack's
 * dashboard — there's nothing there to put in it.)
 *
 * Must be called with the exact raw body text, before any JSON.parse — re-serializing a
 * parsed body can change byte-for-byte formatting and silently break verification.
 */
export async function verifyPaystackSignature(
  env: Env,
  rawBody: string,
  signatureHeader: string | null,
): Promise<boolean> {
  if (!signatureHeader) return false

  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(env.PAYSTACK_SECRET_KEY),
    { name: 'HMAC', hash: 'SHA-512' },
    false,
    ['sign'],
  )
  const digest = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(rawBody))
  const expected = Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')

  // Constant-time-ish comparison — lengths differ for a forged signature almost always,
  // and a timing leak on a hex digest comparison isn't the practical attack surface here,
  // but equal-length mismatches still walk the whole string rather than short-circuiting.
  if (expected.length !== signatureHeader.length) return false
  let diff = 0
  for (let i = 0; i < expected.length; i++) {
    diff |= expected.charCodeAt(i) ^ signatureHeader.charCodeAt(i)
  }
  return diff === 0
}

interface InitializeTransactionResult {
  authorizationUrl: string
  accessCode: string
  reference: string
}

/**
 * Initializes a Checkout transaction against the project's own Paystack subaccount
 * (`PAYSTACK_SUBACCOUNT_CODE`) so Elevare's revenue settles separately from any other
 * project on the same Paystack account — see docs/02-architecture-and-stack.md §1a. Amount
 * is in NGN; Paystack's API wants kobo (NGN * 100).
 */
export async function initializeTransaction(
  env: Env,
  input: { email: string; amountNgn: number; reference: string; callbackUrl: string },
): Promise<InitializeTransactionResult> {
  const data = await paystackRequest<{
    authorization_url: string
    access_code: string
    reference: string
  }>(env, '/transaction/initialize', {
    method: 'POST',
    body: {
      email: input.email,
      amount: Math.round(input.amountNgn * 100),
      reference: input.reference,
      callback_url: input.callbackUrl,
      subaccount: env.PAYSTACK_SUBACCOUNT_CODE || undefined,
    },
  })
  return {
    authorizationUrl: data.authorization_url,
    accessCode: data.access_code,
    reference: data.reference,
  }
}

interface VerifyTransactionResult {
  status: string
  amountNgn: number
  reference: string
  paidAt: string | null
}

/** Used by the frontend's post-checkout return page to confirm status without waiting on the webhook. */
export async function verifyTransaction(env: Env, reference: string): Promise<VerifyTransactionResult> {
  const data = await paystackRequest<{
    status: string
    amount: number
    reference: string
    paid_at: string | null
  }>(env, `/transaction/verify/${encodeURIComponent(reference)}`)
  return {
    status: data.status,
    amountNgn: data.amount / 100,
    reference: data.reference,
    paidAt: data.paid_at,
  }
}

/**
 * Looks up the account holder's name for a bank account number — Paystack's own NUBAN
 * resolution, the standard anti-fraud/anti-typo practice for bank transfer forms (confirm
 * the name before money moves, rather than trusting free-text the sender typed). The
 * frontend's withdrawal form uses this to fill the account name automatically instead of
 * asking the student to type it.
 */
export async function resolveAccountNumber(
  env: Env,
  input: { accountNumber: string; bankCode: string },
): Promise<{ accountName: string }> {
  const data = await paystackRequest<{ account_name: string }>(
    env,
    `/bank/resolve?account_number=${encodeURIComponent(input.accountNumber)}&bank_code=${encodeURIComponent(input.bankCode)}`,
  )
  return { accountName: data.account_name }
}

/**
 * Exchanges a bank account number for a Paystack `recipient_code` — the only bank detail
 * Elevare stores going forward, per backend/CLAUDE.md's "never store raw bank credentials"
 * rule.
 */
export async function createTransferRecipient(
  env: Env,
  input: { name: string; accountNumber: string; bankCode: string },
): Promise<{ recipientCode: string }> {
  const data = await paystackRequest<{ recipient_code: string }>(env, '/transferrecipient', {
    method: 'POST',
    body: {
      type: 'nuban',
      name: input.name,
      account_number: input.accountNumber,
      bank_code: input.bankCode,
      currency: 'NGN',
    },
  })
  return { recipientCode: data.recipient_code }
}

/**
 * Looks up a transfer's real, current status by the `transfer_code` we got back from
 * `initiateTransfer` — Paystack transfers settle asynchronously, so "the API call to start it
 * didn't throw" (what `initiateTransfer` tells you) and "the money actually arrived" (what
 * this tells you) are genuinely different facts. Used by the payout reconciliation job
 * (`src/jobs/reconcile-payouts.ts`), never at withdrawal time itself.
 */
export async function fetchTransferStatus(env: Env, transferCode: string): Promise<{ status: string }> {
  const data = await paystackRequest<{ status: string }>(env, `/transfer/${encodeURIComponent(transferCode)}`)
  return { status: data.status }
}

/**
 * Pays a referrer's withdrawal out to their bank account. `amountNgn` is the full amount the
 * referrer requested — the platform absorbs Paystack's transfer fee (confirmed 2026-12-23,
 * see backend/CLAUDE.md), so this never deducts a fee before sending.
 */
export async function initiateTransfer(
  env: Env,
  input: { amountNgn: number; recipientCode: string; reason: string; reference: string },
): Promise<{ transferCode: string; status: string }> {
  const data = await paystackRequest<{ transfer_code: string; status: string }>(env, '/transfer', {
    method: 'POST',
    body: {
      source: 'balance',
      amount: Math.round(input.amountNgn * 100),
      recipient: input.recipientCode,
      reason: input.reason,
      reference: input.reference,
    },
  })
  return { transferCode: data.transfer_code, status: data.status }
}
