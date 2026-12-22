import type { PostgrestClient } from '@supabase/postgrest-js'
import { generateCertificateCode } from './certificate-code'
import { generateCertificatePdf } from './certificate-pdf'
import { isCloudinaryConfigured, uploadRawToCloudinary } from './cloudinary-upload'

/**
 * Renders and uploads the certificate PDF, then stamps `pdf_url` onto the row. Best-effort:
 * PDF generation/upload never blocks or fails certificate issuance itself (the certificate —
 * verification code, DB row — is the part that matters; the PDF is a nice-to-have artifact
 * of it). Guarded like the Turnstile widget / proxy.ts Supabase refresh: no-ops entirely
 * until real Cloudinary credentials exist (see docs/08-session-handoff.md §4).
 */
async function tryAttachCertificatePdf(
  supabase: PostgrestClient,
  env: Env,
  certificate: { id: string; verification_code: string; course_id: string; issued_at: string },
  studentName: string,
) {
  if (!isCloudinaryConfigured(env)) return

  try {
    const { data: course } = await supabase
      .from('courses')
      .select('title')
      .eq('id', certificate.course_id)
      .maybeSingle()
    const courseTitle = (course as { title?: string } | null)?.title ?? 'Elevare AI Academy course'
    const verifyUrl = `${env.APP_BASE_URL}/verify/${certificate.verification_code}`

    const pdfBytes = await generateCertificatePdf({
      studentName,
      courseTitle,
      issuedAt: new Date(certificate.issued_at),
      verificationCode: certificate.verification_code,
      verifyUrl,
    })

    const pdfUrl = await uploadRawToCloudinary(env, {
      bytes: pdfBytes,
      publicId: `certificates/${certificate.verification_code}`,
      filename: `${certificate.verification_code}.pdf`,
      contentType: 'application/pdf',
    })

    await supabase.from('certificates').update({ pdf_url: pdfUrl }).eq('id', certificate.id)
  } catch (err) {
    // Never let a PDF/upload failure surface as a certificate-issuance failure.
    console.error('Failed to generate/upload certificate PDF', err)
  }
}

/**
 * Checks whether `userId` has now completed every lesson in `courseId` and, if so, issues a
 * certificate (idempotent — a unique (user_id, course_id) constraint backs this up if two
 * completions race each other). Returns the certificate row if one now exists, else null.
 *
 * `studentName` is whatever the frontend captured at signup into Supabase Auth
 * `user_metadata.full_name` (see frontend's signup-form.tsx) — there's no `profiles` table
 * yet (see the Phase 2 migration's header comment), so the JWT is the only source of a
 * display name without adding one.
 */
export async function maybeIssueCertificate(
  supabase: PostgrestClient,
  env: Env,
  userId: string,
  courseId: string,
  studentName: string,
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

  await tryAttachCertificatePdf(supabase, env, issued, studentName)
  return issued
}
