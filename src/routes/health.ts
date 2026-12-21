import { Hono } from 'hono'

export const health = new Hono<{ Bindings: Env }>().get('/', (c) => {
  return c.json({ status: 'ok', service: 'elevare-ai-academy-backend' })
})
