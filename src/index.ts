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
import { releaseRefundWindowCommissions } from './jobs/release-refund-window'

const app = new Hono<{ Bindings: Env }>()

app.use(
  '*',
  cors({
    origin: (origin, c) => (origin === c.env.APP_BASE_URL ? origin : null),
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

// Named export for tests (`app.request(...)` — Hono's own test helper, not on a plain
// `{ fetch, scheduled }` object). The default export below is what Cloudflare actually
// invokes: a plain Hono instance has no `scheduled` export, and the runtime only looks at
// the default export's `fetch`/`scheduled` methods, so the two need to stay separate.
export { app }

export default {
  fetch: app.fetch,
  scheduled: async (_controller, env) => {
    await releaseRefundWindowCommissions(env)
  },
} satisfies ExportedHandler<Env>
