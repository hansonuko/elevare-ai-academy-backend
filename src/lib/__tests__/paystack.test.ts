import { describe, expect, it } from 'vitest'
import { verifyPaystackSignature } from '../paystack'

const testEnv = { PAYSTACK_WEBHOOK_SECRET: 'sk_test_secret' } as unknown as Env

async function signHex(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-512' },
    false,
    ['sign'],
  )
  const digest = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body))
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

describe('verifyPaystackSignature', () => {
  it('accepts a correctly signed body', async () => {
    const body = JSON.stringify({ event: 'charge.success', data: { reference: 'ref_123' } })
    const signature = await signHex('sk_test_secret', body)
    expect(await verifyPaystackSignature(testEnv, body, signature)).toBe(true)
  })

  it('rejects a body signed with the wrong secret', async () => {
    const body = JSON.stringify({ event: 'charge.success' })
    const signature = await signHex('wrong_secret', body)
    expect(await verifyPaystackSignature(testEnv, body, signature)).toBe(false)
  })

  it('rejects a tampered body', async () => {
    const original = JSON.stringify({ event: 'charge.success', data: { amount: 100000 } })
    const signature = await signHex('sk_test_secret', original)
    const tampered = JSON.stringify({ event: 'charge.success', data: { amount: 999999999 } })
    expect(await verifyPaystackSignature(testEnv, tampered, signature)).toBe(false)
  })

  it('rejects a missing signature header', async () => {
    expect(await verifyPaystackSignature(testEnv, '{}', null)).toBe(false)
  })
})
