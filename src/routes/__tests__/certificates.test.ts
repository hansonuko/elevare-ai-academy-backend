import { beforeEach, describe, expect, it, vi } from 'vitest'
import { app } from '../../index'
import { createSupabaseMock } from '../../test-helpers/supabase-mock'

const { getSupabaseClientMock } = vi.hoisted(() => ({ getSupabaseClientMock: vi.fn() }))
vi.mock('../../lib/supabase', () => ({ getSupabaseClient: getSupabaseClientMock }))

const testEnv = { APP_BASE_URL: 'http://localhost:3000' } as unknown as Env

beforeEach(() => {
  getSupabaseClientMock.mockReset()
})

describe('GET /certificates/verify/:code', () => {
  it('requires no auth and reports a valid certificate', async () => {
    const supabase = createSupabaseMock([
      {
        data: { issued_at: '2026-01-01T00:00:00Z', courses: { title: 'Web Dev 101' } },
        error: null,
      },
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const res = await app.request('/certificates/verify/ABCD1234WXYZ', {}, testEnv)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      valid: true,
      courseTitle: 'Web Dev 101',
      issuedAt: '2026-01-01T00:00:00Z',
      pdfUrl: null,
    })
  })

  it('returns a clear not-found shape for an unknown code', async () => {
    const supabase = createSupabaseMock([{ data: null, error: null }])
    getSupabaseClientMock.mockReturnValue(supabase)

    const res = await app.request('/certificates/verify/NOPE', {}, testEnv)
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ valid: false })
  })
})
