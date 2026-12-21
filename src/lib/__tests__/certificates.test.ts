import { afterEach, describe, expect, it, vi } from 'vitest'
import { maybeIssueCertificate } from '../certificates'
import { createSupabaseMock } from '../../test-helpers/supabase-mock'

const unconfiguredEnv = {
  APP_BASE_URL: 'http://localhost:3000',
  CLOUDINARY_CLOUD_NAME: '',
  CLOUDINARY_API_KEY: '',
  CLOUDINARY_API_SECRET: '',
} as unknown as Env

const configuredEnv = {
  APP_BASE_URL: 'http://localhost:3000',
  CLOUDINARY_CLOUD_NAME: 'demo-cloud',
  CLOUDINARY_API_KEY: 'demo-key',
  CLOUDINARY_API_SECRET: 'demo-secret',
} as unknown as Env

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('maybeIssueCertificate', () => {
  it('issues a certificate without attempting a PDF upload when Cloudinary is unconfigured', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const supabase = createSupabaseMock([
      { data: [{ id: 'm1' }], error: null }, // modules for course
      { data: [{ id: 'lesson-1' }], error: null }, // lessons for those modules
      { data: null, error: null, count: 1 }, // completed count
      { data: null, error: null }, // no existing certificate
      {
        data: { id: 'cert-1', course_id: 'course-1', verification_code: 'ABCD1234WXYZ', pdf_url: null },
        error: null,
      }, // newly issued certificate
    ])

    const result = await maybeIssueCertificate(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      supabase as any,
      unconfiguredEnv,
      'user-1',
      'course-1',
      'Ada Lovelace',
    )

    expect(result).toMatchObject({ id: 'cert-1' })
    expect(fetchMock).not.toHaveBeenCalled()
    // Exactly 5 calls — no course-title lookup or pdf_url update attempted.
    expect(supabase.from).toHaveBeenCalledTimes(5)
  })

  it('generates and uploads a certificate PDF, then stamps pdf_url, when Cloudinary is configured', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => '',
      json: async () => ({ secure_url: 'https://res.cloudinary.com/demo-cloud/raw/upload/certificates/ABCD1234WXYZ.pdf' }),
    })
    vi.stubGlobal('fetch', fetchMock)

    const supabase = createSupabaseMock([
      { data: [{ id: 'm1' }], error: null },
      { data: [{ id: 'lesson-1' }], error: null },
      { data: null, error: null, count: 1 },
      { data: null, error: null },
      {
        data: { id: 'cert-1', course_id: 'course-1', verification_code: 'ABCD1234WXYZ', pdf_url: null },
        error: null,
      },
      { data: { title: 'Full AI Stack' }, error: null }, // course title lookup for the PDF
      { data: null, error: null }, // pdf_url update
    ])

    const result = await maybeIssueCertificate(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      supabase as any,
      configuredEnv,
      'user-1',
      'course-1',
      'Ada Lovelace',
    )

    expect(result).toMatchObject({ id: 'cert-1' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.cloudinary.com/v1_1/demo-cloud/raw/upload')
    expect(supabase.from).toHaveBeenCalledTimes(7)
  })

  it('never fails certificate issuance when the PDF upload throws', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('network down'))
    vi.stubGlobal('fetch', fetchMock)

    const supabase = createSupabaseMock([
      { data: [{ id: 'm1' }], error: null },
      { data: [{ id: 'lesson-1' }], error: null },
      { data: null, error: null, count: 1 },
      { data: null, error: null },
      {
        data: { id: 'cert-1', course_id: 'course-1', verification_code: 'ABCD1234WXYZ', pdf_url: null },
        error: null,
      },
      { data: { title: 'Full AI Stack' }, error: null },
    ])

    const result = await maybeIssueCertificate(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      supabase as any,
      configuredEnv,
      'user-1',
      'course-1',
      'Ada Lovelace',
    )

    expect(result).toMatchObject({ id: 'cert-1' })
  })
})
