import { afterEach, describe, expect, it, vi } from 'vitest'
import { confirmUserEmail, generateMagicLink, getAuthUser, setUserBan } from '../supabase-admin'

const testEnv = {
  SUPABASE_URL: 'https://test.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'service-role-secret',
} as unknown as Env

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('getAuthUser', () => {
  it('fetches the user from the admin API', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ id: 'user-1', email: 'ada@example.com', created_at: 't1' }),
    })
    vi.stubGlobal('fetch', fetchMock)

    const result = await getAuthUser(testEnv, 'user-1')
    expect(result).toMatchObject({ id: 'user-1', email: 'ada@example.com' })
    expect(fetchMock).toHaveBeenCalledWith(
      'https://test.supabase.co/auth/v1/admin/users/user-1',
      expect.objectContaining({ headers: expect.objectContaining({ apikey: 'service-role-secret' }) }),
    )
  })

  it('throws on a non-ok response', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 404, text: async () => 'not found' }))
    await expect(getAuthUser(testEnv, 'missing')).rejects.toThrow(/404/)
  })
})

describe('setUserBan', () => {
  it('PUTs a ban_duration', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) })
    vi.stubGlobal('fetch', fetchMock)

    await setUserBan(testEnv, 'user-1', '876000h')

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(init.method).toBe('PUT')
    expect(JSON.parse(init.body as string)).toEqual({ ban_duration: '876000h' })
  })
})

describe('confirmUserEmail', () => {
  it('PUTs email_confirm: true', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) })
    vi.stubGlobal('fetch', fetchMock)

    await confirmUserEmail(testEnv, 'user-1')

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(JSON.parse(init.body as string)).toEqual({ email_confirm: true })
  })
})

describe('generateMagicLink', () => {
  it('returns the action link from the admin API', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ action_link: 'https://test.supabase.co/auth/v1/verify?token=abc' }),
    })
    vi.stubGlobal('fetch', fetchMock)

    const result = await generateMagicLink(testEnv, 'ada@example.com', 'https://app.example.com')
    expect(result).toEqual({ actionLink: 'https://test.supabase.co/auth/v1/verify?token=abc' })

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://test.supabase.co/auth/v1/admin/generate_link')
    expect(JSON.parse(init.body as string)).toEqual({
      type: 'magiclink',
      email: 'ada@example.com',
      options: { redirect_to: 'https://app.example.com' },
    })
  })
})
