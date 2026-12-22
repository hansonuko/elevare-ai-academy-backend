import { describe, expect, it } from 'vitest'
// pdf-lib is a devDependency used ONLY here, to parse the bytes our zero-dependency writer
// produces and assert they're structurally valid. It is never imported from src/index.ts's
// reachable graph, so it's never part of the deployed Worker bundle — see the comment atop
// ../certificate-pdf.ts for why pdf-lib itself can't be a runtime dependency here.
import { PDFDocument } from 'pdf-lib'
import { generateCertificatePdf } from '../certificate-pdf'

describe('generateCertificatePdf', () => {
  it('produces a single-page PDF that a standard parser can load', async () => {
    const bytes = await generateCertificatePdf({
      studentName: 'Ada Lovelace',
      courseTitle: 'Full AI Stack (Advanced)',
      issuedAt: new Date('2026-01-15T00:00:00Z'),
      verificationCode: 'ABCD1234WXYZ',
      verifyUrl: 'https://elevare.ai/verify/ABCD1234WXYZ',
    })

    expect(new TextDecoder().decode(bytes.slice(0, 8))).toBe('%PDF-1.4')

    const parsed = await PDFDocument.load(bytes)
    expect(parsed.getPageCount()).toBe(1)
    const page = parsed.getPage(0)
    expect(page.getSize()).toEqual({ width: 842, height: 595 })
  })

  it('escapes parentheses/backslashes so the PDF string literal stays well-formed', async () => {
    const bytes = await generateCertificatePdf({
      studentName: 'Jane (Test) Doe',
      courseTitle: 'Web Dev (Node.js)',
      issuedAt: new Date('2026-01-15T00:00:00Z'),
      verificationCode: 'ABCD1234WXYZ',
      verifyUrl: 'https://elevare.ai/verify/ABCD1234WXYZ',
    })

    const parsed = await PDFDocument.load(bytes)
    expect(parsed.getPageCount()).toBe(1)
  })
})
