import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { exportCriticalTablesBackup } from '../export-backup'
import { createSupabaseMock } from '../../test-helpers/supabase-mock'

const { getSupabaseClientMock } = vi.hoisted(() => ({ getSupabaseClientMock: vi.fn() }))
vi.mock('../../lib/supabase', () => ({ getSupabaseClient: getSupabaseClientMock }))

const unconfiguredEnv = { ADMIN_ALERT_EMAIL: '' } as unknown as Env
const configuredEnv = {
  ADMIN_ALERT_EMAIL: 'founder@example.com',
  RESEND_API_KEY: 'resend_test_key',
  RESEND_FROM_EMAIL: 'noreply@elevareaiacademy.online',
} as unknown as Env

beforeEach(() => {
  getSupabaseClientMock.mockReset()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('exportCriticalTablesBackup', () => {
  it('skips entirely when ADMIN_ALERT_EMAIL is not configured', async () => {
    await exportCriticalTablesBackup(unconfiguredEnv)
    expect(getSupabaseClientMock).not.toHaveBeenCalled()
  })

  it('exports every critical table and emails the snapshot as an attachment', async () => {
    // 7 critical tables, each queried once.
    const supabase = createSupabaseMock(
      Array.from({ length: 7 }, () => ({ data: [{ id: 'row-1' }], error: null })),
    )
    getSupabaseClientMock.mockReturnValue(supabase)

    const fetchMock = vi.fn().mockResolvedValue({ ok: true, text: async () => '' })
    vi.stubGlobal('fetch', fetchMock)

    await exportCriticalTablesBackup(configuredEnv)

    expect(supabase.from).toHaveBeenCalledTimes(7)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://api.resend.com/emails')
    const body = JSON.parse(init.body as string)
    expect(body.to).toBe('founder@example.com')
    expect(body.attachments).toHaveLength(1)
    expect(body.attachments[0].filename).toMatch(/^elevare-backup-\d{4}-\d{2}-\d{2}\.json$/)

    const decoded = JSON.parse(atob(body.attachments[0].content))
    expect(decoded.tables.profiles).toEqual([{ id: 'row-1' }])
  })

  it('continues exporting other tables when one table query fails', async () => {
    const results: { data: unknown; error: unknown }[] = Array.from({ length: 7 }, () => ({
      data: [{ id: 'row-1' }],
      error: null,
    }))
    results[1] = { data: null, error: { message: 'boom' } }
    const supabase = createSupabaseMock(results)
    getSupabaseClientMock.mockReturnValue(supabase)

    const fetchMock = vi.fn().mockResolvedValue({ ok: true, text: async () => '' })
    vi.stubGlobal('fetch', fetchMock)

    await exportCriticalTablesBackup(configuredEnv)

    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
