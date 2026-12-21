// Same ambiguous-character exclusion as referral-code.ts, but kept separate: certificate
// codes are public (printed on a PDF, typed into a verify page) and have a different length
// tradeoff than referral codes, so the two alphabets drifting independently is intentional.
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
const LENGTH = 12

export function generateCertificateCode(): string {
  const bytes = new Uint8Array(LENGTH)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (byte) => ALPHABET[byte % ALPHABET.length]).join('')
}
