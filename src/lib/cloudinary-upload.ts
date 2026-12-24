/**
 * Signed Cloudinary uploads (raw files — certificate PDFs, room file-shelf uploads — and
 * images — profile photos). Uses the Web Crypto API for the SHA-1 signature (same approach
 * as referral-code.ts/certificate-code.ts for randomness) — no Cloudinary SDK, since the
 * official Node SDK isn't Workers-clean and this only needs a couple of endpoints.
 *
 * Cloudinary's signing algorithm: sort every param that will be sent (besides `file`,
 * `cloud_name`, `resource_type`, `api_key`), join as `key=value&key=value`, append the API
 * secret, then SHA-1 hex the result. See
 * https://cloudinary.com/documentation/signatures (same contract for every SDK).
 */

export function isCloudinaryConfigured(env: Env): boolean {
  return Boolean(env.CLOUDINARY_CLOUD_NAME && env.CLOUDINARY_API_KEY && env.CLOUDINARY_API_SECRET)
}

async function sha1Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(input))
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

/**
 * Uploads raw bytes to Cloudinary (`resource_type: raw` — no image/video processing, just
 * file storage behind a CDN URL) and returns the resulting `secure_url`. Re-uploading the
 * same `publicId` overwrites the previous asset, so callers can safely retry.
 */
export async function uploadRawToCloudinary(
  env: Env,
  input: { bytes: Uint8Array; publicId: string; filename: string; contentType: string },
): Promise<string> {
  const timestamp = Math.floor(Date.now() / 1000)
  const paramsToSign = `public_id=${input.publicId}&timestamp=${timestamp}`
  const signature = await sha1Hex(`${paramsToSign}${env.CLOUDINARY_API_SECRET}`)

  const form = new FormData()
  form.set('file', new Blob([input.bytes], { type: input.contentType }), input.filename)
  form.set('public_id', input.publicId)
  form.set('timestamp', String(timestamp))
  form.set('api_key', env.CLOUDINARY_API_KEY)
  form.set('signature', signature)

  const res = await fetch(`https://api.cloudinary.com/v1_1/${env.CLOUDINARY_CLOUD_NAME}/raw/upload`, {
    method: 'POST',
    body: form,
  })

  if (!res.ok) {
    throw new Error(`Cloudinary upload failed (${res.status}): ${await res.text()}`)
  }

  const json = (await res.json()) as { secure_url?: string }
  if (!json.secure_url) {
    throw new Error('Cloudinary upload response missing secure_url')
  }
  return json.secure_url
}

/**
 * Uploads an image to Cloudinary (`resource_type: image`, not `raw` — lets Cloudinary serve
 * an optimized/resized asset, unlike uploadRawToCloudinary's plain file storage). Used for
 * profile photos. Same signed-upload approach as uploadRawToCloudinary above.
 */
export async function uploadImageToCloudinary(
  env: Env,
  input: { bytes: Uint8Array; publicId: string; filename: string; contentType: string },
): Promise<string> {
  const timestamp = Math.floor(Date.now() / 1000)
  const paramsToSign = `public_id=${input.publicId}&timestamp=${timestamp}`
  const signature = await sha1Hex(`${paramsToSign}${env.CLOUDINARY_API_SECRET}`)

  const form = new FormData()
  form.set('file', new Blob([input.bytes], { type: input.contentType }), input.filename)
  form.set('public_id', input.publicId)
  form.set('timestamp', String(timestamp))
  form.set('api_key', env.CLOUDINARY_API_KEY)
  form.set('signature', signature)

  const res = await fetch(`https://api.cloudinary.com/v1_1/${env.CLOUDINARY_CLOUD_NAME}/image/upload`, {
    method: 'POST',
    body: form,
  })

  if (!res.ok) {
    throw new Error(`Cloudinary image upload failed (${res.status}): ${await res.text()}`)
  }

  const json = (await res.json()) as { secure_url?: string }
  if (!json.secure_url) {
    throw new Error('Cloudinary image upload response missing secure_url')
  }
  return json.secure_url
}
