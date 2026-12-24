import { beforeEach, describe, expect, it, vi } from 'vitest'
import { app } from '../../index'
import { createTestToken } from '../../test-helpers/auth'
import { createSupabaseMock } from '../../test-helpers/supabase-mock'

const { getSupabaseClientMock } = vi.hoisted(() => ({ getSupabaseClientMock: vi.fn() }))
vi.mock('../../lib/supabase', () => ({ getSupabaseClient: getSupabaseClientMock }))

const testEnv = {
  APP_BASE_URL: 'http://localhost:3000',
  SUPABASE_URL: 'https://test.supabase.co',
} as unknown as Env

beforeEach(() => {
  getSupabaseClientMock.mockReset()
})

describe('GET /referrals/me', () => {
  it('requires auth', async () => {
    const res = await app.request('/referrals/me', {}, testEnv)
    expect(res.status).toBe(401)
  })

  it('returns the referral code, link, funnel, and direct referrals', async () => {
    const supabase = createSupabaseMock([
      { data: { referral_code: 'ABCD1234' }, error: null },
      {
        data: [
          { id: 'r1', referred_id: 'u1', status: 'verified', created_at: '2026-01-01T00:00:00Z' },
          { id: 'r2', referred_id: 'u2', status: 'signed_up', created_at: '2026-01-02T00:00:00Z' },
        ],
        error: null,
      },
      {
        data: [
          { id: 'u1', email: 'one@example.com', full_name: 'Uno Student', avatar_url: 'https://cdn.example/u1.png' },
          { id: 'u2', email: 'two@example.com', full_name: null, avatar_url: null },
        ],
        error: null,
      },
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken()
    const res = await app.request('/referrals/me', { headers: { Authorization: `Bearer ${token}` } }, testEnv)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      referralCode: 'ABCD1234',
      referralLink: 'http://localhost:3000/signup?ref=ABCD1234',
      funnel: { signedUp: 2, verified: 1, paid: 0 },
      teamSize: 2,
      directReferrals: [
        {
          id: 'r1',
          referredUserId: 'u1',
          referredEmail: 'one@example.com',
          referredName: 'Uno Student',
          referredAvatarUrl: 'https://cdn.example/u1.png',
          status: 'verified',
          createdAt: '2026-01-01T00:00:00Z',
        },
        {
          id: 'r2',
          referredUserId: 'u2',
          referredEmail: 'two@example.com',
          referredName: null,
          referredAvatarUrl: null,
          status: 'signed_up',
          createdAt: '2026-01-02T00:00:00Z',
        },
      ],
    })
  })

  it('returns 404 when the profile does not exist', async () => {
    const supabase = createSupabaseMock([{ data: null, error: null }])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken()
    const res = await app.request('/referrals/me', { headers: { Authorization: `Bearer ${token}` } }, testEnv)
    expect(res.status).toBe(404)
  })
})

describe('GET /referrals/team', () => {
  it('returns an empty array when the user has no referrals', async () => {
    const supabase = createSupabaseMock([{ data: [], error: null }])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken()
    const res = await app.request('/referrals/team', { headers: { Authorization: `Bearer ${token}` } }, testEnv)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual([])
  })

  it('returns lessons-completed and last-active per team member', async () => {
    const supabase = createSupabaseMock([
      { data: [{ referred_id: 'u1', status: 'verified' }], error: null },
      {
        data: [{ id: 'u1', email: 'one@example.com', full_name: 'Uno Student', avatar_url: 'https://cdn.example/u1.png' }],
        error: null,
      },
      {
        data: [
          { user_id: 'u1', completed_at: '2026-01-01T00:00:00Z' },
          { user_id: 'u1', completed_at: '2026-01-05T00:00:00Z' },
        ],
        error: null,
      },
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken()
    const res = await app.request('/referrals/team', { headers: { Authorization: `Bearer ${token}` } }, testEnv)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual([
      {
        referredUserId: 'u1',
        referredEmail: 'one@example.com',
        referredName: 'Uno Student',
        referredAvatarUrl: 'https://cdn.example/u1.png',
        status: 'verified',
        lessonsCompleted: 2,
        lastActiveAt: '2026-01-05T00:00:00Z',
      },
    ])
  })
})

describe('POST /referrals/verify', () => {
  async function verify(token: string, ip?: string) {
    return app.request(
      '/referrals/verify',
      { method: 'POST', headers: { Authorization: `Bearer ${token}`, ...(ip ? { 'cf-connecting-ip': ip } : {}) } },
      testEnv,
    )
  }

  it('requires auth', async () => {
    const res = await verify('not-a-real-token')
    expect(res.status).toBe(401)
  })

  it('no-ops when the user has no pending referral', async () => {
    const supabase = createSupabaseMock([{ data: null, error: null }])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken()
    const res = await verify(token, '1.2.3.4')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ verified: false })
  })

  it('verifies cleanly when no fraud signal is present', async () => {
    const supabase = createSupabaseMock([
      { data: { id: 'ref-1', referrer_id: 'referrer-1', status: 'signed_up' }, error: null },
      { data: { last_signup_ip: '9.9.9.9' }, error: null },
      { data: null, error: null, count: 0 },
      { data: null, error: null },
      { data: null, error: null },
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken()
    const res = await verify(token, '1.2.3.4')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ verified: true, fraudFlag: false })
    expect(supabase.rpc).toHaveBeenCalledWith('ensure_referral_branch_room', { p_referrer_id: 'referrer-1' })
  })

  it('flags when the signup IP matches the referrer’s own last IP', async () => {
    const supabase = createSupabaseMock([
      { data: { id: 'ref-1', referrer_id: 'referrer-1', status: 'signed_up' }, error: null },
      { data: { last_signup_ip: '1.2.3.4' }, error: null },
      { data: null, error: null },
      { data: null, error: null },
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken()
    const res = await verify(token, '1.2.3.4')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ verified: true, fraudFlag: true })
  })

  it('flags on IP velocity once this signup makes it the Nth with this IP', async () => {
    // 2 *prior* referrals already share this IP — this signup is the 3rd, which is the
    // configured threshold. The count query can't see this signup's own row yet (its `ip`
    // column isn't set until the update below), so the route must account for +1 itself.
    const supabase = createSupabaseMock([
      { data: { id: 'ref-1', referrer_id: 'referrer-1', status: 'signed_up' }, error: null },
      { data: { last_signup_ip: '9.9.9.9' }, error: null },
      { data: null, error: null, count: 2 },
      { data: null, error: null },
      { data: null, error: null },
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken()
    const res = await verify(token, '1.2.3.4')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ verified: true, fraudFlag: true })
  })

  it('does not flag velocity when below the threshold', async () => {
    const supabase = createSupabaseMock([
      { data: { id: 'ref-1', referrer_id: 'referrer-1', status: 'signed_up' }, error: null },
      { data: { last_signup_ip: '9.9.9.9' }, error: null },
      { data: null, error: null, count: 1 },
      { data: null, error: null },
      { data: null, error: null },
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken()
    const res = await verify(token, '1.2.3.4')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ verified: true, fraudFlag: false })
  })
})

describe('POST /referrals/:referredId/nudge', () => {
  async function nudge(token: string, message = 'Hey, complete your payment!') {
    return app.request(
      '/referrals/u1/nudge',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ message }),
      },
      testEnv,
    )
  }

  it('404s when the target is not one of the caller’s direct referrals', async () => {
    const supabase = createSupabaseMock([{ data: null, error: null }])
    getSupabaseClientMock.mockReturnValue(supabase)

    const res = await nudge(await createTestToken())
    expect(res.status).toBe(404)
  })

  it('409s when the referral has already paid', async () => {
    const supabase = createSupabaseMock([{ data: { id: 'r1', status: 'paid' }, error: null }])
    getSupabaseClientMock.mockReturnValue(supabase)

    const res = await nudge(await createTestToken())
    expect(res.status).toBe(409)
  })

  it('rate-limits to one nudge per pair per week', async () => {
    const supabase = createSupabaseMock([
      { data: { id: 'r1', status: 'signed_up' }, error: null },
      { data: null, error: null, count: 1 },
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const res = await nudge(await createTestToken())
    expect(res.status).toBe(429)
  })

  it('sends the nudge and logs it when everything checks out', async () => {
    const supabase = createSupabaseMock([
      { data: { id: 'r1', status: 'signed_up' }, error: null },
      { data: null, error: null, count: 0 },
      { data: { full_name: 'Referring Student', email: 'referrer@example.com' }, error: null },
      { data: { email: 'referred@example.com' }, error: null },
      { data: null, error: null },
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const res = await nudge(await createTestToken(), 'Please complete your payment soon!')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ sent: true })
  })
})

describe('GET /referrals/team/:userId/profile', () => {
  it('403s when the target is not the caller\'s own direct referral', async () => {
    const supabase = createSupabaseMock([{ data: null, error: null }])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken()
    const res = await app.request(
      '/referrals/team/stranger-id/profile',
      { headers: { Authorization: `Bearer ${token}` } },
      testEnv,
    )
    expect(res.status).toBe(403)
  })

  it('returns the profile with phone omitted when the target has not opted in', async () => {
    const supabase = createSupabaseMock([
      { data: { id: 'rel-1' }, error: null },
      {
        data: {
          full_name: 'Teammate One',
          email: 'teammate@example.com',
          avatar_url: 'https://res.cloudinary.com/demo/avatar.png',
          bio: 'Building things',
          gender: 'female',
          country: 'Nigeria',
          state: 'Lagos',
          education_level: 'bachelors',
          occupation: 'student',
          phone: '08000000000',
          phone_visible_to_team: false,
        },
        error: null,
      },
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken()
    const res = await app.request(
      '/referrals/team/teammate-id/profile',
      { headers: { Authorization: `Bearer ${token}` } },
      testEnv,
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      name: 'Teammate One',
      avatarUrl: 'https://res.cloudinary.com/demo/avatar.png',
      bio: 'Building things',
      gender: 'female',
      country: 'Nigeria',
      state: 'Lagos',
      educationLevel: 'bachelors',
      occupation: 'student',
      phone: null,
    })
  })

  it('includes phone when the target has opted in', async () => {
    const supabase = createSupabaseMock([
      { data: { id: 'rel-1' }, error: null },
      {
        data: {
          full_name: 'Teammate Two',
          email: 'teammate2@example.com',
          avatar_url: null,
          bio: null,
          gender: null,
          country: null,
          state: null,
          education_level: null,
          occupation: null,
          phone: '08011111111',
          phone_visible_to_team: true,
        },
        error: null,
      },
    ])
    getSupabaseClientMock.mockReturnValue(supabase)

    const token = await createTestToken()
    const res = await app.request(
      '/referrals/team/teammate-id/profile',
      { headers: { Authorization: `Bearer ${token}` } },
      testEnv,
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ phone: '08011111111' })
  })
})
