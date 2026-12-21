import type { PostgrestClient } from '@supabase/postgrest-js'
import { generateCertificateCode } from './certificate-code'

/**
 * Checks whether `userId` has now completed every lesson in `courseId` and, if so, issues a
 * certificate (idempotent — a unique (user_id, course_id) constraint backs this up if two
 * completions race each other). Returns the certificate row if one now exists, else null.
 *
 * PDF rendering is NOT done here — `pdf_url` is left null. Cloudflare Workers has no mature
 * PDF-generation library wired up yet; this is a known follow-up (flagged in
 * docs/03-build-phases.md Phase 2 notes), not an oversight.
 */
export async function maybeIssueCertificate(
  supabase: PostgrestClient,
  userId: string,
  courseId: string,
) {
  const { data: modules } = await supabase.from('modules').select('id').eq('course_id', courseId)
  const moduleIds = (modules ?? []).map((m) => m.id)
  if (moduleIds.length === 0) return null

  const { data: lessons } = await supabase.from('lessons').select('id').in('module_id', moduleIds)
  const lessonIds = (lessons ?? []).map((l) => l.id)
  if (lessonIds.length === 0) return null

  const { count } = await supabase
    .from('lesson_progress')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId)
    .in('lesson_id', lessonIds)
    .not('completed_at', 'is', null)

  if ((count ?? 0) < lessonIds.length) return null

  const { data: existing } = await supabase
    .from('certificates')
    .select('*')
    .eq('user_id', userId)
    .eq('course_id', courseId)
    .maybeSingle()
  if (existing) return existing

  const { data: issued, error } = await supabase
    .from('certificates')
    .insert({ user_id: userId, course_id: courseId, verification_code: generateCertificateCode() })
    .select()
    .single()

  if (error) {
    // Unique violation means a concurrent request already issued it — fetch and return that.
    if (error.code === '23505') {
      const { data: raceWinner } = await supabase
        .from('certificates')
        .select('*')
        .eq('user_id', userId)
        .eq('course_id', courseId)
        .maybeSingle()
      return raceWinner ?? null
    }
    console.error(error)
    return null
  }
  return issued
}
