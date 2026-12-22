import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { requireAuth } from '../middleware/auth'
import { getSupabaseClient } from '../lib/supabase'

type AuthVariables = { userId: string; userRole: 'student' | 'admin' | 'super_admin' }

const FRAUD_VELOCITY_THRESHOLD = 3
const FRAUD_VELOCITY_WINDOW_HOURS = 24

type ProfileRow = { id: string; referral_code: string; email: string; last_signup_ip: string | null }
type ReferralRow = {
  id: string
  referrer_id: string
  referred_id: string
  status: 'signed_up' | 'verified' | 'paid'
  created_at: string
}

// Mounted at /referrals. Everything here reads/writes only the authenticated user's own
// referral data — never another user's, see docs/06-database-schema.md's RLS principles
// (enforced again here even though the service-role client bypasses RLS).
export const referrals = new Hono<{ Bindings: Env; Variables: AuthVariables }>()

referrals.use('*', requireAuth)

referrals.get('/me', async (c) => {
  const userId = c.get('userId')
  const supabase = getSupabaseClient(c.env)

  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select('referral_code')
    .eq('id', userId)
    .maybeSingle()

  if (profileError) {
    console.error(profileError)
    throw new HTTPException(500, { message: 'Failed to load profile' })
  }
  if (!profile) {
    throw new HTTPException(404, { message: 'Profile not found' })
  }

  const { data: referralRows, error: referralsError } = await supabase
    .from('referrals')
    .select('id, referred_id, status, created_at')
    .eq('referrer_id', userId)
    .order('created_at', { ascending: false })

  if (referralsError) {
    console.error(referralsError)
    throw new HTTPException(500, { message: 'Failed to load referrals' })
  }

  const rows = (referralRows ?? []) as Pick<ReferralRow, 'id' | 'referred_id' | 'status' | 'created_at'>[]
  const referredIds = rows.map((r) => r.referred_id)

  let emailByUserId = new Map<string, string>()
  if (referredIds.length > 0) {
    const { data: referredProfiles } = await supabase
      .from('profiles')
      .select('id, email')
      .in('id', referredIds)
    emailByUserId = new Map(
      ((referredProfiles ?? []) as { id: string; email: string }[]).map((p) => [p.id, p.email]),
    )
  }

  const code = (profile as { referral_code: string }).referral_code

  return c.json({
    referralCode: code,
    referralLink: `${c.env.APP_BASE_URL}/signup?ref=${code}`,
    funnel: {
      signedUp: rows.length,
      verified: rows.filter((r) => r.status === 'verified' || r.status === 'paid').length,
      paid: rows.filter((r) => r.status === 'paid').length,
    },
    teamSize: rows.length,
    directReferrals: rows.map((r) => ({
      id: r.id,
      referredEmail: emailByUserId.get(r.referred_id) ?? null,
      status: r.status,
      createdAt: r.created_at,
    })),
  })
})

referrals.get('/team', async (c) => {
  const userId = c.get('userId')
  const supabase = getSupabaseClient(c.env)

  const { data: referralRows, error: referralsError } = await supabase
    .from('referrals')
    .select('referred_id, status')
    .eq('referrer_id', userId)

  if (referralsError) {
    console.error(referralsError)
    throw new HTTPException(500, { message: 'Failed to load referrals' })
  }

  const rows = (referralRows ?? []) as { referred_id: string; status: string }[]
  if (rows.length === 0) {
    return c.json([])
  }

  const referredIds = rows.map((r) => r.referred_id)

  const { data: profileRows } = await supabase
    .from('profiles')
    .select('id, email')
    .in('id', referredIds)
  const emailByUserId = new Map(
    ((profileRows ?? []) as { id: string; email: string }[]).map((p) => [p.id, p.email]),
  )

  const { data: progressRows, error: progressError } = await supabase
    .from('lesson_progress')
    .select('user_id, completed_at')
    .in('user_id', referredIds)
    .not('completed_at', 'is', null)

  if (progressError) {
    console.error(progressError)
    throw new HTTPException(500, { message: 'Failed to load team progress' })
  }

  const progressByUserId = new Map<string, { lessonsCompleted: number; lastActiveAt: string | null }>()
  for (const row of (progressRows ?? []) as { user_id: string; completed_at: string }[]) {
    const existing = progressByUserId.get(row.user_id) ?? { lessonsCompleted: 0, lastActiveAt: null }
    existing.lessonsCompleted += 1
    if (!existing.lastActiveAt || row.completed_at > existing.lastActiveAt) {
      existing.lastActiveAt = row.completed_at
    }
    progressByUserId.set(row.user_id, existing)
  }

  return c.json(
    rows.map((r) => ({
      referredUserId: r.referred_id,
      referredEmail: emailByUserId.get(r.referred_id) ?? null,
      status: r.status,
      lessonsCompleted: progressByUserId.get(r.referred_id)?.lessonsCompleted ?? 0,
      lastActiveAt: progressByUserId.get(r.referred_id)?.lastActiveAt ?? null,
    })),
  )
})

// Marks the authenticated user's own referral (if any) as verified — called once per
// dashboard load from a client-side bootstrap component, since the frontend never calls the
// backend from a Server Component (frontend/CLAUDE.md: TanStack Query owns all server data).
// Idempotent: no-op if there's no referral row, or it's already past `signed_up`.
//
// Fraud heuristics (docs/05-security-and-compliance.md §2), deliberately IP-only for v1 —
// flag, never hard-block:
//  - self-referral signal: this signup's IP matches the referrer's own last known IP
//  - velocity signal: this IP has been used on ≥3 referral signups in the last 24h
referrals.post('/verify', async (c) => {
  const userId = c.get('userId')
  const supabase = getSupabaseClient(c.env)

  const { data: referralRow, error: lookupError } = await supabase
    .from('referrals')
    .select('id, referrer_id, status')
    .eq('referred_id', userId)
    .eq('status', 'signed_up')
    .maybeSingle()

  if (lookupError) {
    console.error(lookupError)
    throw new HTTPException(500, { message: 'Failed to load referral' })
  }
  if (!referralRow) {
    return c.json({ verified: false })
  }

  const referral = referralRow as { id: string; referrer_id: string; status: string }
  const ip = c.req.header('cf-connecting-ip') ?? null

  let fraudFlag = false
  let fraudReason: string | null = null

  if (ip) {
    const { data: referrerProfile } = await supabase
      .from('profiles')
      .select('last_signup_ip')
      .eq('id', referral.referrer_id)
      .maybeSingle()

    if ((referrerProfile as ProfileRow | null)?.last_signup_ip === ip) {
      fraudFlag = true
      fraudReason = 'Signup IP matches the referrer’s own signup IP'
    }

    if (!fraudFlag) {
      const windowStart = new Date(
        Date.now() - FRAUD_VELOCITY_WINDOW_HOURS * 60 * 60 * 1000,
      ).toISOString()
      const { count } = await supabase
        .from('referrals')
        .select('id', { count: 'exact', head: true })
        .eq('ip', ip)
        .gte('created_at', windowStart)

      // `count` is prior referrals sharing this IP — this signup's own row doesn't carry
      // `ip` yet (that's set below), so it isn't included in the count. +1 accounts for it,
      // so the threshold is met on the signup that makes it the Nth, not the N+1th.
      const totalWithThisIp = (count ?? 0) + 1
      if (totalWithThisIp >= FRAUD_VELOCITY_THRESHOLD) {
        fraudFlag = true
        fraudReason = `${totalWithThisIp} referral signups from this IP in the last ${FRAUD_VELOCITY_WINDOW_HOURS}h`
      }
    }
  }

  const { error: updateError } = await supabase
    .from('referrals')
    .update({ status: 'verified', ip, fraud_flag: fraudFlag, fraud_reason: fraudReason })
    .eq('id', referral.id)

  if (updateError) {
    console.error(updateError)
    throw new HTTPException(500, { message: 'Failed to update referral' })
  }

  if (ip) {
    await supabase.from('profiles').update({ last_signup_ip: ip }).eq('id', userId)
  }

  return c.json({ verified: true, fraudFlag })
})
