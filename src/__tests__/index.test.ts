import { describe, expect, it } from 'vitest'
import { app } from '../index'

// Minimal stand-in for the real Worker bindings (cloudflare.config.ts) — only what the
// routes under test actually read. Real values come from .dev.vars / cf secrets, never
// from a test file.
const testEnv = { APP_BASE_URL: 'http://localhost:3000' } as unknown as Env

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
