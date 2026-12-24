import { beforeEach, describe, expect, it, vi } from 'vitest'
import { app } from '../../index'
import { createTestToken } from '../../test-helpers/auth'
import { createSupabaseMock } from '../../test-helpers/supabase-mock'

const { getSupabaseClientMock } = vi.hoisted(() => ({ getSupabaseClientMock: vi.fn() }))
vi.mock('../../lib/supabase', () => ({ getSupabaseClient: getSupabaseClientMock }))

const { uploadImageToCloudinaryMock } = vi.hoisted(() => ({ uploadImageToCloudinaryMock: vi.fn() }))
vi.mock('../../lib/cloudinary-upload', async () => {
  const actual = await vi.importActual<typeof import('../../lib/cloudinary-upload')>('../../lib/cloudinary-upload')
  return { ...actual, uploadImageToCloudinary: uploadImageToCloudinaryMock }
})

const testEnv = {
  SUPABASE_URL: 'https://test.supabase.co',
  CLOUDINARY_CLOUD_NAME: 'demo-cloud',
  CLOUDINARY_API_KEY: 'demo-key',
  CLOUDINARY_API_SECRET: 'demo-secret',
} as unknown as Env

const authHeader = (token: string) => ({ Authorization: `Bearer ${token}` })

const emptyProfileRow = {
  avatar_url: null,
  bio: null,
  gender: null,
  country: null,
  state: null,
  education_level: null,
  phone: null,
  occupation: null,
  phone_visible_to_team: false,
}

beforeEach(() => {
  getSupabaseClientMock.mockReset()
  uploadImageToCloudinaryMock.mockReset()
})

describe('GET /profile/me', () => {
  it('returns 0% completion for a brand-new profile', async () => {
    getSupabaseClientMock.mockReturnValue(createSupabaseMock([{ data: emptyProfileRow, error: null }]))

    const token = await createTestToken()
    const res = await app.request('/profile/me', { headers: authHeader(token) }, testEnv)

    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ completionPercent: 0, bio: null })
  })

  it('computes completion percent from however many fields are filled', async () => {
    getSupabaseClientMock.mockReturnValue(
      createSupabaseMock([
        {
          data: { ...emptyProfileRow, bio: 'Hello', country: 'Nigeria', gender: 'female' },
          error: null,
        },
      ]),
    )

    const token = await createTestToken()
    const res = await app.request('/profile/me', { headers: authHeader(token) }, testEnv)

    expect(res.status).toBe(200)
    // 3 of 8 fields filled
    expect(await res.json()).toMatchObject({ completionPercent: 38 })
  })

  it('404s when no profile row exists', async () => {
    getSupabaseClientMock.mockReturnValue(createSupabaseMock([{ data: null, error: null }]))

    const token = await createTestToken()
    const res = await app.request('/profile/me', { headers: authHeader(token) }, testEnv)

    expect(res.status).toBe(404)
  })
})

describe('PATCH /profile/me', () => {
  it('rejects an invalid enum value', async () => {
    const token = await createTestToken()
    const res = await app.request(
      '/profile/me',
      {
        method: 'PATCH',
        headers: { ...authHeader(token), 'Content-Type': 'application/json' },
        body: JSON.stringify({ gender: 'not-a-real-option' }),
      },
      testEnv,
    )

    expect(res.status).toBe(400)
  })

  it('accepts a valid partial update', async () => {
    getSupabaseClientMock.mockReturnValue(
      createSupabaseMock([{ data: { ...emptyProfileRow, bio: 'Learning AI dev', gender: 'female' }, error: null }]),
    )

    const token = await createTestToken()
    const res = await app.request(
      '/profile/me',
      {
        method: 'PATCH',
        headers: { ...authHeader(token), 'Content-Type': 'application/json' },
        body: JSON.stringify({ bio: 'Learning AI dev', gender: 'female' }),
      },
      testEnv,
    )

    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ bio: 'Learning AI dev', gender: 'female' })
  })

  it('toggles phoneVisibleToTeam', async () => {
    getSupabaseClientMock.mockReturnValue(
      createSupabaseMock([{ data: { ...emptyProfileRow, phone_visible_to_team: true }, error: null }]),
    )

    const token = await createTestToken()
    const res = await app.request(
      '/profile/me',
      {
        method: 'PATCH',
        headers: { ...authHeader(token), 'Content-Type': 'application/json' },
        body: JSON.stringify({ phoneVisibleToTeam: true }),
      },
      testEnv,
    )

    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ phoneVisibleToTeam: true })
  })
})

describe('POST /profile/me/avatar', () => {
  it('rejects a non-image content type', async () => {
    const form = new FormData()
    form.set('file', new File(['hello'], 'notes.txt', { type: 'text/plain' }))

    const token = await createTestToken()
    const res = await app.request(
      '/profile/me/avatar',
      { method: 'POST', headers: authHeader(token), body: form },
      testEnv,
    )

    expect(res.status).toBe(400)
    expect(uploadImageToCloudinaryMock).not.toHaveBeenCalled()
  })

  it('rejects a file over the 5MB limit', async () => {
    const oversized = new Uint8Array(5 * 1024 * 1024 + 1)
    const form = new FormData()
    form.set('file', new File([oversized], 'photo.jpg', { type: 'image/jpeg' }))

    const token = await createTestToken()
    const res = await app.request(
      '/profile/me/avatar',
      { method: 'POST', headers: authHeader(token), body: form },
      testEnv,
    )

    expect(res.status).toBe(413)
    expect(uploadImageToCloudinaryMock).not.toHaveBeenCalled()
  })

  it('uploads a valid photo and saves the returned URL', async () => {
    uploadImageToCloudinaryMock.mockResolvedValue('https://res.cloudinary.com/demo-cloud/image/upload/profile-avatars/user-123')
    getSupabaseClientMock.mockReturnValue(
      createSupabaseMock([
        {
          data: {
            ...emptyProfileRow,
            avatar_url: 'https://res.cloudinary.com/demo-cloud/image/upload/profile-avatars/user-123',
          },
          error: null,
        },
      ]),
    )

    const form = new FormData()
    form.set('file', new File(['fake-image-bytes'], 'photo.jpg', { type: 'image/jpeg' }))

    const token = await createTestToken()
    const res = await app.request(
      '/profile/me/avatar',
      { method: 'POST', headers: authHeader(token), body: form },
      testEnv,
    )

    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({
      avatarUrl: 'https://res.cloudinary.com/demo-cloud/image/upload/profile-avatars/user-123',
    })
    expect(uploadImageToCloudinaryMock).toHaveBeenCalledWith(
      testEnv,
      expect.objectContaining({ publicId: 'profile-avatars/user-123', contentType: 'image/jpeg' }),
    )
  })
})
