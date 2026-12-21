import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { getSupabaseClient } from '../lib/supabase'

// Mounted at /certificates. GET /verify/:code is deliberately public (no auth) — public
// certificate verification is a feature, not a leak (docs/01-blueprint.md §3.3,
// docs/04-gaps-and-risks.md #14). It only ever exposes what's already printed on the
// certificate: course title and issue date, never raw user/account data.
export const certificates = new Hono<{ Bindings: Env }>()

certificates.get('/verify/:code', async (c) => {
  const supabase = getSupabaseClient(c.env)
  const { data: certificate, error } = await supabase
    .from('certificates')
    .select('issued_at, pdf_url, courses(title)')
    .eq('verification_code', c.req.param('code'))
    .maybeSingle()

  if (error) {
    console.error(error)
    throw new HTTPException(500, { message: 'Failed to verify certificate' })
  }
  if (!certificate) {
    return c.json({ valid: false }, 404)
  }

  const course = Array.isArray(certificate.courses) ? certificate.courses[0] : certificate.courses
  return c.json({
    valid: true,
    courseTitle: course?.title ?? null,
    issuedAt: certificate.issued_at,
    pdfUrl: certificate.pdf_url ?? null,
  })
})
