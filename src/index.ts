import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { HTTPException } from 'hono/http-exception'
import { health } from './routes/health'
import { adminCourses } from './routes/admin/courses'
import { courses } from './routes/courses'
import { progress } from './routes/progress'
import { certificates } from './routes/certificates'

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
app.route('/courses', courses)
app.route('/progress', progress)
app.route('/certificates', certificates)

export default app
