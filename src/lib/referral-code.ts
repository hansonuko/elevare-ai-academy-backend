// Excludes visually ambiguous characters (0/O, 1/I/L) so codes are easy to read aloud or
// retype from a screenshot — referral codes get shared verbally and over chat a lot.
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
const DEFAULT_LENGTH = 8

/**
 * Generates a referral code. Uses the Web Crypto API (available natively in both the
 * Workers runtime and modern Node), never Math.random — this value becomes a permanent,
 * guessable-if-weak identifier tied to a real payout mechanism.
 */
export function generateReferralCode(length: number = DEFAULT_LENGTH): string {
  const bytes = new Uint8Array(length)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (byte) => ALPHABET[byte % ALPHABET.length]).join('')
}

/**
 * True if `code` could plausibly be one we generated — right length and alphabet, nothing
 * more. Does not check whether the code actually exists; that's a database lookup, done by
 * the caller.
 */
export function isWellFormedReferralCode(code: string): boolean {
  if (code.length !== DEFAULT_LENGTH) return false
  return [...code].every((char) => ALPHABET.includes(char))
}
