import { describe, expect, it } from 'vitest'
import { generateReferralCode, isWellFormedReferralCode } from '../referral-code'

describe('generateReferralCode', () => {
  it('generates an 8-character code by default', () => {
    expect(generateReferralCode()).toHaveLength(8)
  })

  it('respects a custom length', () => {
    expect(generateReferralCode(12)).toHaveLength(12)
  })

  it('never includes visually ambiguous characters', () => {
    const codes = Array.from({ length: 200 }, () => generateReferralCode())
    for (const code of codes) {
      expect(code).not.toMatch(/[01OIL]/)
    }
  })

  it('generates codes that are well-formed', () => {
    expect(isWellFormedReferralCode(generateReferralCode())).toBe(true)
  })

  it('is not deterministic', () => {
    const codes = new Set(Array.from({ length: 50 }, () => generateReferralCode()))
    expect(codes.size).toBeGreaterThan(1)
  })
})

describe('isWellFormedReferralCode', () => {
  it('rejects the wrong length', () => {
    expect(isWellFormedReferralCode('SHORT')).toBe(false)
  })

  it('rejects characters outside the alphabet', () => {
    expect(isWellFormedReferralCode('ABCDEFG0')).toBe(false)
  })
})
