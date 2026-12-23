import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { requireAdmin, requireAuth } from '../../middleware/auth'
import { getSupabaseClient } from '../../lib/supabase'

type AuthVariables = { userId: string; userRole: 'student' | 'admin' | 'super_admin' }

// Mounted at /admin (docs/01-blueprint.md §3.8). Every number here is computed by fetching
// the relevant rows and aggregating in the Worker, not a SQL view/RPC — same pattern
// routes/referrals.ts already uses for its own (per-referrer) funnel, and appropriate at
// this project's real data volume (docs/08-session-handoff.md: still pre-launch, no real
// user has been exercised through a real payment yet). Revisit with real SQL aggregation
// (see docs/02-architecture-and-stack.md §1's note on when an ORM/Hyperdrive would earn its
// place) once row counts actually justify it — not before.
export const adminAnalytics = new Hono<{ Bindings: Env; Variables: AuthVariables }>()

adminAnalytics.use('*', requireAuth, requireAdmin)

const SIGNUPS_WINDOW_DAYS = 30

adminAnalytics.get('/analytics', async (c) => {
  const supabase = getSupabaseClient(c.env)
  const windowStart = new Date(Date.now() - SIGNUPS_WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString()

  const [
    signupRows,
    totalReferrals,
    verifiedOrPaidReferrals,
    paidReferrals,
    paidEnrollmentAmounts,
    paidPayoutAmounts,
    certificateCount,
    paidEnrollmentCount,
  ] = await Promise.all([
    supabase.from('profiles').select('created_at').gte('created_at', windowStart),
    supabase.from('referrals').select('id', { count: 'exact', head: true }),
    supabase.from('referrals').select('id', { count: 'exact', head: true }).in('status', ['verified', 'paid']),
    supabase.from('referrals').select('id', { count: 'exact', head: true }).eq('status', 'paid'),
    supabase.from('enrollments').select('amount_paid_ngn').eq('status', 'paid'),
    supabase.from('payout_requests').select('amount_ngn').eq('status', 'paid'),
    supabase.from('certificates').select('id', { count: 'exact', head: true }),
    supabase.from('enrollments').select('id', { count: 'exact', head: true }).eq('status', 'paid'),
  ])

  for (const result of [
    signupRows,
    totalReferrals,
    verifiedOrPaidReferrals,
    paidReferrals,
    paidEnrollmentAmounts,
    paidPayoutAmounts,
    certificateCount,
    paidEnrollmentCount,
  ]) {
    if (result.error) {
      console.error(result.error)
      throw new HTTPException(500, { message: 'Failed to load analytics' })
    }
  }

  const signupsByDay = new Map<string, number>()
  for (const row of (signupRows.data ?? []) as { created_at: string }[]) {
    const day = row.created_at.slice(0, 10)
    signupsByDay.set(day, (signupsByDay.get(day) ?? 0) + 1)
  }

  const revenueNgn = ((paidEnrollmentAmounts.data ?? []) as { amount_paid_ngn: number }[]).reduce(
    (sum, row) => sum + row.amount_paid_ngn,
    0,
  )
  const payoutVolumeNgn = ((paidPayoutAmounts.data ?? []) as { amount_ngn: number }[]).reduce(
    (sum, row) => sum + row.amount_ngn,
    0,
  )

  return c.json({
    signupsByDay: Array.from(signupsByDay.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([day, count]) => ({ day, count })),
    referralFunnel: {
      signedUp: totalReferrals.count ?? 0,
      verified: verifiedOrPaidReferrals.count ?? 0,
      paid: paidReferrals.count ?? 0,
    },
    revenueNgn,
    payoutVolumeNgn,
    courseCompletion: {
      certificatesIssued: certificateCount.count ?? 0,
      paidEnrollments: paidEnrollmentCount.count ?? 0,
    },
  })
})
