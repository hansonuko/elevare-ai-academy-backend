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

export default app
