import { beforeEach, describe, expect, it, vi } from 'vitest'
import { app } from '../../index'
import { createTestToken } from '../../test-helpers/auth'
import { createSupabaseMock } from '../../test-helpers/supabase-mock'

const { getSupabaseClientMock } = vi.hoisted(() => ({ getSupabaseClientMock: vi.fn() }))
vi.mock('../../lib/supabase', () => ({ getSupabaseClient: getSupabaseClientMock }))

// Mocked at the lib level, not via a global `fetch` stub: test-helpers/auth.ts installs its
// own `fetch` stub (for `verifyWithJwks`'s JWKS lookup) once at import time for this whole
// file, and `vi.unstubAllGlobals()` tears down *every* stubbed global regardless of which
// test or helper installed it — stubbing/unstubbing fetch again in here would silently break
// every other test's auth in this file. See backend/CLAUDE.md's note on this if it recurs.
const { uploadRawToCloudinaryMock } = vi.hoisted(() => ({ uploadRawToCloudinaryMock: vi.fn() }))
vi.mock('../../lib/cloudinary-upload', async () => {
  const actual = await vi.importActual<typeof import('../../lib/cloudinary-upload')>('../../lib/cloudinary-upload')
  return { ...actual, uploadRawToCloudinary: uploadRawToCloudinaryMock }
})

const testEnv = {
  APP_BASE_URL: 'http://localhost:3000',
  SUPABASE_URL: 'https://test.supabase.co',
  CLOUDINARY_CLOUD_NAME: 'demo-cloud',
  CLOUDINARY_API_KEY: 'demo-key',
  CLOUDINARY_API_SECRET: 'demo-secret',
} as unknown as Env

const memberRow = { id: 'member-row-1' }
const authHeader = (token: string) => ({ Authorization: `Bearer ${token}` })

beforeEach(() => {
  getSupabaseClientMock.mockReset()
  uploadRawToCloudinaryMock.mockReset()
})

describe('GET /rooms', () => {
  it('requires auth', async () => {
    const res = await app.request('/rooms', {}, testEnv)
    expect(res.status).toBe(401)
  })

  it('returns an empty array when the user belongs to no rooms', async () => {
    const supabase = createSupabaseMock([{ data: [], error: null }])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken()
    const res = await app.request('/rooms', { headers: authHeader(token) }, testEnv)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual([])
  })

  it('lists the rooms the user is a member of', async () => {
    const supabase = createSupabaseMock([
      { data: [{ room_id: 'room-1' }], error: null },
      {
        data: [{ id: 'room-1', type: 'referral_branch', name: "Ada's Team", owner_id: 'user-123', created_at: 't1' }],
        error: null,
      },
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken()
    const res = await app.request('/rooms', { headers: authHeader(token) }, testEnv)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual([
      { id: 'room-1', type: 'referral_branch', name: "Ada's Team", ownerId: 'user-123', createdAt: 't1' },
    ])
  })
})

describe('GET /rooms/:id', () => {
  it('403s a non-member', async () => {
    const supabase = createSupabaseMock([{ data: null, error: null }])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken()
    const res = await app.request('/rooms/room-1', { headers: authHeader(token) }, testEnv)
    expect(res.status).toBe(403)
  })

  it('returns room detail with resolved member names', async () => {
    const supabase = createSupabaseMock([
      { data: memberRow, error: null }, // assertRoomMember
      { data: { id: 'room-1', type: 'project', name: 'Capstone Team', owner_id: 'admin-1', created_at: 't1' }, error: null },
      { data: [{ user_id: 'user-123', joined_at: 't1' }], error: null },
      { data: [{ id: 'user-123', email: 'ada@example.com', full_name: 'Ada Lovelace' }], error: null },
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken()
    const res = await app.request('/rooms/room-1', { headers: authHeader(token) }, testEnv)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      id: 'room-1',
      type: 'project',
      name: 'Capstone Team',
      ownerId: 'admin-1',
      createdAt: 't1',
      members: [{ userId: 'user-123', email: 'ada@example.com', fullName: 'Ada Lovelace', joinedAt: 't1' }],
    })
  })
})

describe('GET/POST /rooms/:id/messages', () => {
  it('returns message history oldest-to-newest with resolved author names', async () => {
    const supabase = createSupabaseMock([
      { data: memberRow, error: null }, // assertRoomMember
      {
        data: [
          { id: 'm2', user_id: 'user-123', body: 'second', created_at: 't2' },
          { id: 'm1', user_id: 'user-123', body: 'first', created_at: 't1' },
        ],
        error: null,
      },
      { data: [{ id: 'user-123', email: 'ada@example.com', full_name: 'Ada Lovelace' }], error: null },
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken()
    const res = await app.request('/rooms/room-1/messages', { headers: authHeader(token) }, testEnv)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual([
      { id: 'm1', userId: 'user-123', authorName: 'Ada Lovelace', body: 'first', createdAt: 't1' },
      { id: 'm2', userId: 'user-123', authorName: 'Ada Lovelace', body: 'second', createdAt: 't2' },
    ])
  })

  it('403s a non-member trying to post', async () => {
    const supabase = createSupabaseMock([{ data: null, error: null }])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken()
    const res = await app.request(
      '/rooms/room-1/messages',
      { method: 'POST', headers: { ...authHeader(token), 'Content-Type': 'application/json' }, body: JSON.stringify({ body: 'hi' }) },
      testEnv,
    )
    expect(res.status).toBe(403)
  })

  it('posts a message as the authenticated member', async () => {
    const supabase = createSupabaseMock([
      { data: memberRow, error: null }, // assertRoomMember
      { data: { id: 'm1', user_id: 'user-123', body: 'hello room', created_at: 't1' }, error: null },
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken()
    const res = await app.request(
      '/rooms/room-1/messages',
      { method: 'POST', headers: { ...authHeader(token), 'Content-Type': 'application/json' }, body: JSON.stringify({ body: 'hello room' }) },
      testEnv,
    )
    expect(res.status).toBe(201)
    expect(await res.json()).toMatchObject({ id: 'm1', userId: 'user-123', body: 'hello room' })
    expect(supabase.from).toHaveBeenCalledWith('room_messages')
  })

  it('rejects an empty message body', async () => {
    const supabase = createSupabaseMock([{ data: memberRow, error: null }])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken()
    const res = await app.request(
      '/rooms/room-1/messages',
      { method: 'POST', headers: { ...authHeader(token), 'Content-Type': 'application/json' }, body: JSON.stringify({ body: '' }) },
      testEnv,
    )
    expect(res.status).toBe(400)
  })
})

describe('room tasks', () => {
  it('creates a task without an assignee', async () => {
    const supabase = createSupabaseMock([
      { data: memberRow, error: null }, // assertRoomMember (caller)
      { data: { id: 'task-1', title: 'Write README', status: 'todo', assignee_id: null, created_by: 'user-123', created_at: 't1', updated_at: 't1' }, error: null },
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken()
    const res = await app.request(
      '/rooms/room-1/tasks',
      { method: 'POST', headers: { ...authHeader(token), 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'Write README' }) },
      testEnv,
    )
    expect(res.status).toBe(201)
    expect(await res.json()).toMatchObject({ id: 'task-1', title: 'Write README', status: 'todo' })
  })

  it('403s when the proposed assignee is not a room member', async () => {
    const supabase = createSupabaseMock([
      { data: memberRow, error: null }, // caller is a member
      { data: null, error: null }, // assignee is not
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken()
    const res = await app.request(
      '/rooms/room-1/tasks',
      {
        method: 'POST',
        headers: { ...authHeader(token), 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Write README', assigneeId: '11111111-1111-4111-8111-111111111111' }),
      },
      testEnv,
    )
    expect(res.status).toBe(403)
  })

  it('updates a task’s status', async () => {
    const supabase = createSupabaseMock([
      { data: memberRow, error: null }, // assertRoomMember
      { data: { id: 'task-1', title: 'Write README', status: 'doing', assignee_id: null, created_by: 'user-123', created_at: 't1', updated_at: 't2' }, error: null },
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken()
    const res = await app.request(
      '/rooms/room-1/tasks/task-1',
      { method: 'PATCH', headers: { ...authHeader(token), 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'doing' }) },
      testEnv,
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ status: 'doing' })
  })

  it('404s updating a task that does not belong to the room', async () => {
    const supabase = createSupabaseMock([
      { data: memberRow, error: null },
      { data: null, error: null },
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken()
    const res = await app.request(
      '/rooms/room-1/tasks/task-404',
      { method: 'PATCH', headers: { ...authHeader(token), 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'done' }) },
      testEnv,
    )
    expect(res.status).toBe(404)
  })

  it('deletes a task', async () => {
    const supabase = createSupabaseMock([
      { data: memberRow, error: null },
      { data: null, error: null },
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken()
    const res = await app.request(
      '/rooms/room-1/tasks/task-1',
      { method: 'DELETE', headers: authHeader(token) },
      testEnv,
    )
    expect(res.status).toBe(204)
  })
})

describe('room files', () => {
  it('lists files', async () => {
    const supabase = createSupabaseMock([
      { data: memberRow, error: null },
      { data: [{ id: 'f1', user_id: 'user-123', filename: 'notes.pdf', url: 'https://cdn/notes.pdf', content_type: 'application/pdf', size_bytes: 100, created_at: 't1' }], error: null },
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken()
    const res = await app.request('/rooms/room-1/files', { headers: authHeader(token) }, testEnv)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject([{ id: 'f1', filename: 'notes.pdf' }])
  })

  it('uploads a file to Cloudinary and records it', async () => {
    uploadRawToCloudinaryMock.mockResolvedValue(
      'https://res.cloudinary.com/demo-cloud/raw/upload/rooms/room-1/abc.txt',
    )

    const supabase = createSupabaseMock([
      { data: memberRow, error: null }, // assertRoomMember
      {
        data: {
          id: 'f1',
          user_id: 'user-123',
          filename: 'notes.txt',
          url: 'https://res.cloudinary.com/demo-cloud/raw/upload/rooms/room-1/abc.txt',
          content_type: 'text/plain',
          size_bytes: 11,
          created_at: 't1',
        },
        error: null,
      },
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken()
    const form = new FormData()
    form.set('file', new File(['hello world'], 'notes.txt', { type: 'text/plain' }))

    const res = await app.request(
      '/rooms/room-1/files',
      { method: 'POST', headers: authHeader(token), body: form },
      testEnv,
    )
    expect(res.status).toBe(201)
    expect(await res.json()).toMatchObject({ id: 'f1', filename: 'notes.txt' })
    expect(uploadRawToCloudinaryMock).toHaveBeenCalledWith(
      testEnv,
      expect.objectContaining({ filename: 'notes.txt', contentType: 'text/plain' }),
    )
  })

  it('rejects an upload with no file', async () => {
    const supabase = createSupabaseMock([{ data: memberRow, error: null }])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken()
    const form = new FormData()
    const res = await app.request(
      '/rooms/room-1/files',
      { method: 'POST', headers: authHeader(token), body: form },
      testEnv,
    )
    expect(res.status).toBe(400)
  })
})
