import { beforeEach, describe, expect, it, vi } from 'vitest'
import { app } from '../../../index'
import { createTestToken } from '../../../test-helpers/auth'
import { createSupabaseMock } from '../../../test-helpers/supabase-mock'

const { getSupabaseClientMock } = vi.hoisted(() => ({ getSupabaseClientMock: vi.fn() }))
vi.mock('../../../lib/supabase', () => ({ getSupabaseClient: getSupabaseClientMock }))

const testEnv = { APP_BASE_URL: 'http://localhost:3000' } as unknown as Env

beforeEach(() => {
  getSupabaseClientMock.mockReset()
})

describe('POST /admin/rooms', () => {
  it('rejects a student', async () => {
    const token = await createTestToken({ role: 'student' })
    const res = await app.request(
      '/admin/rooms',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Capstone Team', memberIds: ['11111111-1111-4111-8111-111111111111'] }),
      },
      testEnv,
    )
    expect(res.status).toBe(403)
  })

  it('creates a project room with the given members', async () => {
    const supabase = createSupabaseMock([
      { data: { id: 'room-1', type: 'project', name: 'Capstone Team', owner_id: 'admin-1', created_at: 't1' }, error: null },
      { data: null, error: null }, // room_members insert
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken({ sub: 'admin-1', role: 'admin' })
    const res = await app.request(
      '/admin/rooms',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Capstone Team',
          memberIds: ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'],
        }),
      },
      testEnv,
    )
    expect(res.status).toBe(201)
    expect(await res.json()).toMatchObject({ id: 'room-1', type: 'project', name: 'Capstone Team' })
    expect(supabase.from).toHaveBeenCalledWith('room_members')
  })

  it('rejects an empty member list', async () => {
    const token = await createTestToken({ role: 'admin' })
    const res = await app.request(
      '/admin/rooms',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Capstone Team', memberIds: [] }),
      },
      testEnv,
    )
    expect(res.status).toBe(400)
  })
})

describe('GET /admin/rooms', () => {
  it('lists every room', async () => {
    const supabase = createSupabaseMock([
      { data: [{ id: 'room-1', type: 'referral_branch', name: "Ada's Team", owner_id: 'user-1', created_at: 't1' }], error: null },
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken({ role: 'admin' })
    const res = await app.request('/admin/rooms', { headers: { Authorization: `Bearer ${token}` } }, testEnv)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject([{ id: 'room-1' }])
  })
})
