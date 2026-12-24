import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { HTTPException } from 'hono/http-exception'
import { requireAuth } from '../middleware/auth'
import { getSupabaseClient } from '../lib/supabase'
import { sendNudgeSchema } from '../schemas/referrals'
import { paymentNudgeEmail, sendEmail } from '../lib/resend'

type AuthVariables = { userId: string; userRole: 'student' | 'admin' | 'super_admin' }

const FRAUD_VELOCITY_THRESHOLD = 3
const FRAUD_VELOCITY_WINDOW_HOURS = 24
const NUDGE_RATE_LIMIT_DAYS = 7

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

  let profileById = new Map<string, { email: string; full_name: string | null; avatar_url: string | null }>()
  if (referredIds.length > 0) {
    const { data: referredProfiles } = await supabase
      .from('profiles')
      .select('id, email, full_name, avatar_url')
      .in('id', referredIds)
    profileById = new Map(
      (
        (referredProfiles ?? []) as { id: string; email: string; full_name: string | null; avatar_url: string | null }[]
      ).map((p) => [p.id, { email: p.email, full_name: p.full_name, avatar_url: p.avatar_url }]),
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
      referredUserId: r.referred_id,
      referredEmail: profileById.get(r.referred_id)?.email ?? null,
      referredName: profileById.get(r.referred_id)?.full_name ?? null,
      referredAvatarUrl: profileById.get(r.referred_id)?.avatar_url ?? null,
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
    .select('id, email, full_name, avatar_url')
    .in('id', referredIds)
  const profileById = new Map(
    ((profileRows ?? []) as { id: string; email: string; full_name: string | null; avatar_url: string | null }[]).map(
      (p) => [p.id, { email: p.email, full_name: p.full_name, avatar_url: p.avatar_url }],
    ),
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
      referredEmail: profileById.get(r.referred_id)?.email ?? null,
      referredName: profileById.get(r.referred_id)?.full_name ?? null,
      referredAvatarUrl: profileById.get(r.referred_id)?.avatar_url ?? null,
      status: r.status,
      lessonsCompleted: progressByUserId.get(r.referred_id)?.lessonsCompleted ?? 0,
      lastActiveAt: progressByUserId.get(r.referred_id)?.lastActiveAt ?? null,
    })),
  )
})

// A referrer's own direct referral IS the "team"/"branch team" relationship in this product
// — both /referrals/me's directReferrals and /referrals/team read the identical underlying
// `referrals WHERE referrer_id = caller` set (referral depth is one level, see
// backend/CLAUDE.md), just displaying different stats. So "can the caller view this user's
// profile" and "is this user the caller's direct referral" are the same check — no separate
// authorization table needed.
referrals.get('/team/:userId/profile', async (c) => {
  const requesterId = c.get('userId')
  const targetId = c.req.param('userId')
  const supabase = getSupabaseClient(c.env)

  const { data: relationship, error: relationshipError } = await supabase
    .from('referrals')
    .select('id')
    .eq('referrer_id', requesterId)
    .eq('referred_id', targetId)
    .maybeSingle()

  if (relationshipError) {
    console.error(relationshipError)
    throw new HTTPException(500, { message: 'Failed to verify team membership' })
  }
  if (!relationship) {
    throw new HTTPException(403, { message: 'Not a member of your team' })
  }

  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select(
      'full_name, email, avatar_url, bio, gender, country, state, education_level, occupation, phone, phone_visible_to_team',
    )
    .eq('id', targetId)
    .maybeSingle()

  if (profileError) {
    console.error(profileError)
    throw new HTTPException(500, { message: 'Failed to load profile' })
  }
  if (!profile) {
    throw new HTTPException(404, { message: 'Profile not found' })
  }

  const row = profile as {
    full_name: string | null
    email: string
    avatar_url: string | null
    bio: string | null
    gender: string | null
    country: string | null
    state: string | null
    education_level: string | null
    occupation: string | null
    phone: string | null
    phone_visible_to_team: boolean
  }

  return c.json({
    name: row.full_name ?? row.email,
    avatarUrl: row.avatar_url,
    bio: row.bio,
    gender: row.gender,
    country: row.country,
    state: row.state,
    educationLevel: row.education_level,
    occupation: row.occupation,
    // Phone is the one field a teammate must explicitly opt into sharing — everything else
    // here is already visible on the team roster itself (name/email/progress), this is just
    // the fuller picture, not new exposure. See the migration's header comment.
    phone: row.phone_visible_to_team ? row.phone : null,
  })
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

  // If the referrer is already a Team Lead (an *existing* referral_branch room), this
  // backfills the newly-verified referral into it. The RPC no-ops if the referrer isn't a
  // Team Lead yet — the room's first creation happens from the webhook handler instead, see
  // routes/webhooks.ts.
  const { error: roomError } = await supabase.rpc('ensure_referral_branch_room', {
    p_referrer_id: referral.referrer_id,
  })
  if (roomError) {
    console.error('ensure_referral_branch_room failed', roomError)
  }

  return c.json({ verified: true, fraudFlag })
})

// Sends a one-off reminder email, on the referrer's behalf, to one of their own direct,
// not-yet-paid referrals — docs/01-blueprint.md §3.5's payment-nudge feature. Deliberately
// not an in-app message/inbox (that's Phase 5's rooms, not this) — see
// docs/09-referral-program-agreement.md §9's acceptable-use rule this enforces: the target
// must be the caller's own referral, must not already be paid, and is rate-limited to one
// nudge per pair per week.
referrals.post('/:referredId/nudge', zValidator('json', sendNudgeSchema), async (c) => {
  const referrerId = c.get('userId')
  const referredId = c.req.param('referredId')
  const { message } = c.req.valid('json')
  const supabase = getSupabaseClient(c.env)

  const { data: referralRow, error: referralError } = await supabase
    .from('referrals')
    .select('id, status')
    .eq('referrer_id', referrerId)
    .eq('referred_id', referredId)
    .maybeSingle()

  if (referralError) {
    console.error(referralError)
    throw new HTTPException(500, { message: 'Failed to load referral' })
  }
  if (!referralRow) {
    throw new HTTPException(404, { message: 'That person is not one of your direct referrals' })
  }
  if ((referralRow as { status: string }).status === 'paid') {
    throw new HTTPException(409, { message: 'This referral has already paid — nothing to nudge' })
  }

  const rateLimitSince = new Date(Date.now() - NUDGE_RATE_LIMIT_DAYS * 24 * 60 * 60 * 1000).toISOString()
  const { count: recentNudgeCount } = await supabase
    .from('referral_nudges')
    .select('id', { count: 'exact', head: true })
    .eq('referrer_id', referrerId)
    .eq('referred_id', referredId)
    .gte('created_at', rateLimitSince)

  if ((recentNudgeCount ?? 0) > 0) {
    throw new HTTPException(429, {
      message: `You can send this person one reminder every ${NUDGE_RATE_LIMIT_DAYS} days`,
    })
  }

  const [{ data: referrerProfile }, { data: referredProfile }] = await Promise.all([
    supabase.from('profiles').select('full_name, email').eq('id', referrerId).maybeSingle(),
    supabase.from('profiles').select('email').eq('id', referredId).maybeSingle(),
  ])

  const referredEmail = (referredProfile as { email?: string } | null)?.email
  if (!referredEmail) {
    throw new HTTPException(500, { message: 'Could not resolve that referral’s email' })
  }
  const referrerName =
    (referrerProfile as { full_name?: string | null; email?: string } | null)?.full_name ??
    (referrerProfile as { email?: string } | null)?.email ??
    'A friend'

  await sendEmail(c.env, {
    to: referredEmail,
    subject: `${referrerName} sent you a reminder about Elevare AI Academy`,
    html: paymentNudgeEmail({ referrerName, message }),
  })

  const { error: insertError } = await supabase
    .from('referral_nudges')
    .insert({ referrer_id: referrerId, referred_id: referredId, message })

  if (insertError) {
    console.error('Failed to log referral nudge', insertError)
  }

  return c.json({ sent: true })
})
