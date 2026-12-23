import { beforeEach, describe, expect, it, vi } from 'vitest'
import { pingSupabaseKeepAlive } from '../supabase-keep-alive'
import { createSupabaseMock } from '../../test-helpers/supabase-mock'

const { getSupabaseClientMock } = vi.hoisted(() => ({ getSupabaseClientMock: vi.fn() }))
vi.mock('../../lib/supabase', () => ({ getSupabaseClient: getSupabaseClientMock }))

const testEnv = {} as unknown as Env

beforeEach(() => {
  getSupabaseClientMock.mockReset()
})

describe('pingSupabaseKeepAlive', () => {
  it('reads one row without throwing when the ping succeeds', async () => {
    const supabase = createSupabaseMock([{ data: [{ id: 'course-1' }], error: null }])
    getSupabaseClientMock.mockReturnValue(supabase)

    await expect(pingSupabaseKeepAlive(testEnv)).resolves.toBeUndefined()
    expect(supabase.from).toHaveBeenCalledWith('courses')
  })

  it('logs and returns rather than throwing when the ping fails', async () => {
    const supabase = createSupabaseMock([{ data: null, error: { message: 'timeout' } }])
    getSupabaseClientMock.mockReturnValue(supabase)

    await expect(pingSupabaseKeepAlive(testEnv)).resolves.toBeUndefined()
  })
})
