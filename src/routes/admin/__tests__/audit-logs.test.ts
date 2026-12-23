import { beforeEach, describe, expect, it, vi } from 'vitest'
import { app } from '../../../index'
import { createTestToken } from '../../../test-helpers/auth'
import { createSupabaseMock } from '../../../test-helpers/supabase-mock'

const { getSupabaseClientMock } = vi.hoisted(() => ({ getSupabaseClientMock: vi.fn() }))
vi.mock('../../../lib/supabase', () => ({ getSupabaseClient: getSupabaseClientMock }))

const testEnv = { APP_BASE_URL: 'http://localhost:3000' } as unknown as Env
const authHeader = (token: string) => ({ Authorization: `Bearer ${token}` })

beforeEach(() => {
  getSupabaseClientMock.mockReset()
})

describe('GET /admin/audit-logs', () => {
  it('rejects a student', async () => {
    const token = await createTestToken({ role: 'student' })
    const res = await app.request('/admin/audit-logs', { headers: authHeader(token) }, testEnv)
    expect(res.status).toBe(403)
  })

  it('resolves actor emails and handles a null (system) actor', async () => {
    const supabase = createSupabaseMock([
      {
        data: [
          {
            id: 'log-1',
            actor_id: 'admin-1',
            action: 'payout_approved',
            target_table: 'payout_requests',
            target_id: 'req-1',
            before_json: { status: 'pending' },
            after_json: { status: 'paid' },
            reason: null,
            created_at: 't2',
          },
          {
            id: 'log-2',
            actor_id: null,
            action: 'system_cleanup',
            target_table: 'webhook_events',
            target_id: 'evt-1',
            before_json: null,
            after_json: null,
            reason: null,
            created_at: 't1',
          },
        ],
        error: null,
      },
      { data: [{ id: 'admin-1', email: 'admin@example.com' }], error: null },
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken({ role: 'admin' })
    const res = await app.request('/admin/audit-logs', { headers: authHeader(token) }, testEnv)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual([
      {
        id: 'log-1',
        actorId: 'admin-1',
        actorEmail: 'admin@example.com',
        action: 'payout_approved',
        targetTable: 'payout_requests',
        targetId: 'req-1',
        beforeJson: { status: 'pending' },
        afterJson: { status: 'paid' },
        reason: null,
        createdAt: 't2',
      },
      {
        id: 'log-2',
        actorId: null,
        actorEmail: null,
        action: 'system_cleanup',
        targetTable: 'webhook_events',
        targetId: 'evt-1',
        beforeJson: null,
        afterJson: null,
        reason: null,
        createdAt: 't1',
      },
    ])
  })
})
