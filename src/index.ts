import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { HTTPException } from 'hono/http-exception'
import { health } from './routes/health'
import { adminCourses } from './routes/admin/courses'
import { adminReferrals } from './routes/admin/referrals'
import { courses } from './routes/courses'
import { progress } from './routes/progress'
import { certificates } from './routes/certificates'
import { referrals } from './routes/referrals'
import { enrollments } from './routes/enrollments'
import { webhooks } from './routes/webhooks'
import { wallet } from './routes/wallet'
import { adminPayouts } from './routes/admin/payouts'
import { rooms } from './routes/rooms'
import { adminRooms } from './routes/admin/rooms'
import { support } from './routes/support'
import { adminSupport } from './routes/admin/support'
import { adminUsers } from './routes/admin/users'
import { adminAnalytics } from './routes/admin/analytics'
import { adminAuditLogs } from './routes/admin/audit-logs'
import { profile } from './routes/profile'
import { releaseRefundWindowCommissions } from './jobs/release-refund-window'
import { reconcilePayouts } from './jobs/reconcile-payouts'
import { pingSupabaseKeepAlive } from './jobs/supabase-keep-alive'
import { exportCriticalTablesBackup } from './jobs/export-backup'
import {
  REFUND_WINDOW_RELEASE_CRON,
  PAYOUT_RECONCILIATION_CRON,
  SUPABASE_KEEP_ALIVE_CRON,
  BACKUP_EXPORT_CRON,
} from './lib/cron-schedules'

const app = new Hono<{ Bindings: Env }>()

app.use(
  '*',
  cors({
    origin: (origin, c) => {
      const allowed = (c.env.ALLOWED_ORIGINS ?? '').split(',')
      return allowed.includes(origin) ? origin : null
    },
    credentials: true,
  }),
)

app.onError((err, c) => {
  if (err instanceof HTTPException) {
    return err.getResponse()
  }
  console.error(err)
  return c.json({ error: 'Internal server error' }, 500)
})

app.route('/health', health)
app.route('/admin', adminCourses)
app.route('/admin', adminReferrals)
app.route('/courses', courses)
app.route('/progress', progress)
app.route('/certificates', certificates)
app.route('/referrals', referrals)
app.route('/enrollments', enrollments)
app.route('/webhooks', webhooks)
app.route('/wallet', wallet)
app.route('/admin', adminPayouts)
app.route('/rooms', rooms)
app.route('/admin', adminRooms)
app.route('/support', support)
app.route('/admin', adminSupport)
app.route('/admin', adminUsers)
app.route('/admin', adminAnalytics)
app.route('/admin', adminAuditLogs)
app.route('/profile', profile)

// Named export for tests (`app.request(...)` — Hono's own test helper, not on a plain
// `{ fetch, scheduled }` object). The default export below is what Cloudflare actually
// invokes: a plain Hono instance has no `scheduled` export, and the runtime only looks at
// the default export's `fetch`/`scheduled` methods, so the two need to stay separate.
export { app }

export default {
  fetch: app.fetch,
  // Every Cron Trigger declared in cloudflare.config.ts's `triggers` array invokes this same
  // `scheduled()` handler — `controller.cron` is which schedule actually fired, so this
  // dispatches to exactly one job per invocation rather than running all four every time.
  scheduled: async (controller, env) => {
    switch (controller.cron) {
      case REFUND_WINDOW_RELEASE_CRON:
        await releaseRefundWindowCommissions(env)
        break
      case PAYOUT_RECONCILIATION_CRON:
        await reconcilePayouts(env)
        break
      case SUPABASE_KEEP_ALIVE_CRON:
        await pingSupabaseKeepAlive(env)
        break
      case BACKUP_EXPORT_CRON:
        await exportCriticalTablesBackup(env)
        break
      default:
        console.error(`scheduled(): unrecognized cron "${controller.cron}"`)
    }
  },
} satisfies ExportedHandler<Env>
