import { vi } from 'vitest'
import { sign } from 'hono/jwt'
import type { HonoJsonWebKey } from 'hono/utils/jwt/jws'

// Real Supabase tokens are ES256-signed against a JWKS endpoint, not HS256 against a shared
// secret (see backend/src/middleware/auth.ts) — so tests mint their own locally-generated
// ES256 keypair and serve its public half from a mocked `fetch` wherever a test's code path
// calls out to the JWKS URI. This exercises the exact same `verifyWithJwks` call production
// uses, just against a key we control instead of the real Supabase project.
const TEST_KID = 'test-key'

let keyPairPromise: Promise<{ privateJwk: HonoJsonWebKey; publicJwk: HonoJsonWebKey }> | null = null

async function getTestKeyPair() {
  if (!keyPairPromise) {
    keyPairPromise = (async () => {
      const { privateKey, publicKey } = (await crypto.subtle.generateKey(
        { name: 'ECDSA', namedCurve: 'P-256' },
        true,
        ['sign', 'verify'],
      )) as CryptoKeyPair
      const privateJwk = (await crypto.subtle.exportKey('jwk', privateKey)) as HonoJsonWebKey
      const publicJwk = (await crypto.subtle.exportKey('jwk', publicKey)) as HonoJsonWebKey
      privateJwk.kid = TEST_KID
      privateJwk.alg = 'ES256'
      publicJwk.kid = TEST_KID
      publicJwk.alg = 'ES256'
      return { privateJwk, publicJwk }
    })()
  }
  return keyPairPromise
}

// Mocks `fetch` for every test file that imports this helper, so `verifyWithJwks`'s internal
// JWKS fetch resolves to our locally-generated test key instead of hitting the real Supabase
// project. Any request that isn't a JWKS lookup falls through to the real `fetch`.
const originalFetch = globalThis.fetch
vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
  if (url.includes('/.well-known/jwks.json')) {
    const { publicJwk } = await getTestKeyPair()
    return new Response(JSON.stringify({ keys: [publicJwk] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }
  return originalFetch(input, init)
})

export async function createTestToken(
  opts: { sub?: string; role?: 'admin' | 'super_admin' | 'student' } = {},
) {
  const { privateJwk } = await getTestKeyPair()
  return sign(
    {
      sub: opts.sub ?? 'user-123',
      app_metadata: opts.role && opts.role !== 'student' ? { role: opts.role } : {},
      exp: Math.floor(Date.now() / 1000) + 3600,
    },
    privateJwk,
    'ES256',
  )
}
