import { describe, expect, it } from 'vitest'
import { app } from '../index'

// Minimal stand-in for the real Worker bindings (cloudflare.config.ts) — only what the
// routes under test actually read. Real values come from .dev.vars / cf secrets, never
// from a test file.
const testEnv = { APP_BASE_URL: 'http://localhost:3000' } as unknown as Env

// Guards against a real production bug (found 2026-12-23): the CORS origin check used to
// compare against a single APP_BASE_URL, which broke every request once the frontend
// started serving from more than one hostname (workers.dev + the apex custom domain + the
// admin subdomain) — rejected origins show up to the browser as a generic "Failed to fetch"
// on every screen, not a helpful CORS error.
describe('CORS', () => {
  const allowedOriginsEnv = {
    ALLOWED_ORIGINS: 'https://a.example.com,https://b.example.com',
  } as unknown as Env

  it('echoes back an origin present in ALLOWED_ORIGINS', async () => {
    const res = await app.request(
      '/health',
      { headers: { Origin: 'https://b.example.com' } },
      allowedOriginsEnv,
    )
    expect(res.headers.get('access-control-allow-origin')).toBe('https://b.example.com')
  })

  it('omits the allow-origin header for an origin not in the list', async () => {
    const res = await app.request(
      '/health',
      { headers: { Origin: 'https://not-allowed.example.com' } },
      allowedOriginsEnv,
    )
    expect(res.headers.get('access-control-allow-origin')).toBeNull()
  })

  it('does not throw when ALLOWED_ORIGINS is unset', async () => {
    const res = await app.request('/health', { headers: { Origin: 'https://x.example.com' } }, testEnv)
    expect(res.status).toBe(200)
    expect(res.headers.get('access-control-allow-origin')).toBeNull()
  })
})

// Per AGENTS.md: `cf dev` is for humans, not for verifying work in an agent session.
// This exercises the real Hono app via its built-in `.request()` test helper instead —
// no dev server, no network, same routing/middleware/error-handling logic.
describe('GET /health', () => {
  it('reports ok', async () => {
    const res = await app.request('/health', {}, testEnv)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      status: 'ok',
      service: 'elevare-ai-academy-backend',
    })
  })
})

describe('unknown route', () => {
  it('returns a 404 rather than throwing', async () => {
    const res = await app.request('/does-not-exist', {}, testEnv)
    expect(res.status).toBe(404)
  })
})
