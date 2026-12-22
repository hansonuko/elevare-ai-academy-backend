/**
 * Hand-rolled, zero-dependency PDF writer for the single-page certificate. Every mature PDF
 * library we tried (pdf-lib included) pulls in a CJS-only transitive dependency (pdf-lib →
 * `pako`, used unconditionally by its core for stream compression) that the `cf`/
 * `@cloudflare/vite-plugin` Workers bundler can't load (`ReferenceError: exports is not
 * defined` — the exact failure class already documented in backend/CLAUDE.md for
 * `@supabase/supabase-js`). Swapping libraries doesn't help: anything that does real DEFLATE
 * compression needs a zlib implementation, and none of the pure-JS ones ship a clean ESM
 * build. A certificate is one page of borders + plain text, well within hand-writing raw,
 * *uncompressed* PDF 1.4 directly — fully valid, and it sidesteps the whole dependency class
 * instead of fighting the bundler again. `pdf-lib` is kept as a devDependency purely so tests
 * can load the bytes this produces and assert they're structurally valid (see
 * src/lib/__tests__/certificate-pdf.test.ts) without it ever being reachable from
 * src/index.ts (i.e. never part of the deployed Worker bundle).
 */

const PAGE_WIDTH = 842 // A4 landscape, points
const PAGE_HEIGHT = 595

// Standard 14 fonts have no embedded metrics here, so centering uses an average-glyph-width
// heuristic (fraction of font size) rather than real character widths. Good enough for a
// centered look on a certificate; not meant to be typographically exact.
const AVG_CHAR_WIDTH: Record<string, number> = {
  Helvetica: 0.556,
  'Times-Bold': 0.56,
  'Times-Italic': 0.5,
}

function estimateTextWidth(text: string, font: keyof typeof AVG_CHAR_WIDTH, size: number) {
  return text.length * size * AVG_CHAR_WIDTH[font]
}

// Standard 14 fonts only cover (Win)AnsiEncoding-ish Latin text. Stripping to printable ASCII
// keeps both the glyph mapping and this writer's string-escaping unambiguous — no embedded
// font + ToUnicode CMap here to support full Unicode names.
function sanitizeForPdf(text: string): string {
  const stripped = text.replace(/[^\x20-\x7E]/g, '').trim()
  return stripped || 'N/A'
}

function escapePdfString(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')
}

class PdfWriter {
  private chunks: string[] = []
  private length = 0
  private offsets: number[] = []

  constructor() {
    this.append('%PDF-1.4\n')
  }

  private append(text: string) {
    this.chunks.push(text)
    this.length += text.length // body is ASCII-only by construction, so char count === byte count
  }

  addObject(body: string): number {
    const objNum = this.offsets.length + 1
    this.offsets.push(this.length)
    this.append(`${objNum} 0 obj\n${body}\nendobj\n`)
    return objNum
  }

  addStreamObject(dict: Record<string, string>, streamContent: string): number {
    const dictEntries = Object.entries({ ...dict, Length: String(streamContent.length) })
      .map(([key, value]) => `/${key} ${value}`)
      .join(' ')
    return this.addObject(`<< ${dictEntries} >>\nstream\n${streamContent}\nendstream`)
  }

  build(rootObjNum: number): Uint8Array {
    const xrefOffset = this.length
    const count = this.offsets.length + 1
    let xref = `xref\n0 ${count}\n0000000000 65535 f\r\n`
    for (const offset of this.offsets) {
      xref += `${String(offset).padStart(10, '0')} 00000 n\r\n`
    }
    this.append(xref)
    this.append(`trailer\n<< /Size ${count} /Root ${rootObjNum} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`)
    return new TextEncoder().encode(this.chunks.join(''))
  }
}

function centeredText(
  text: string,
  y: number,
  font: 'F1' | 'F2' | 'F3',
  fontName: keyof typeof AVG_CHAR_WIDTH,
  size: number,
  color: [number, number, number],
) {
  const clean = sanitizeForPdf(text)
  const x = (PAGE_WIDTH - estimateTextWidth(clean, fontName, size)) / 2
  const [r, g, b] = color
  return [
    'BT',
    `${r} ${g} ${b} rg`,
    `/${font} ${size} Tf`,
    `${x.toFixed(2)} ${y.toFixed(2)} Td`,
    `(${escapePdfString(clean)}) Tj`,
    'ET',
  ].join('\n')
}

export async function generateCertificatePdf(input: {
  studentName: string
  courseTitle: string
  issuedAt: Date
  verificationCode: string
  verifyUrl: string
}): Promise<Uint8Array> {
  const maroon: [number, number, number] = [0.4, 0.07, 0.11]
  const gold: [number, number, number] = [0.7, 0.55, 0.2]
  const ink: [number, number, number] = [0.15, 0.1, 0.1]
  const muted: [number, number, number] = [0.4, 0.4, 0.4]

  const issuedLabel = `Issued ${input.issuedAt.toLocaleDateString('en-GB', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  })}`

  const content = [
    'q',
    `${maroon.join(' ')} RG`,
    '10 w',
    `5 5 ${PAGE_WIDTH - 10} ${PAGE_HEIGHT - 10} re`,
    'S',
    `${gold.join(' ')} RG`,
    '1.5 w',
    `24 24 ${PAGE_WIDTH - 48} ${PAGE_HEIGHT - 48} re`,
    'S',
    'Q',
    centeredText('ELEVARE AI ACADEMY', PAGE_HEIGHT - 90, 'F2', 'Times-Bold', 20, maroon),
    centeredText('Certificate of Completion', PAGE_HEIGHT - 125, 'F3', 'Times-Italic', 16, muted),
    centeredText('This certifies that', PAGE_HEIGHT - 190, 'F1', 'Helvetica', 13, muted),
    centeredText(input.studentName, PAGE_HEIGHT - 230, 'F2', 'Times-Bold', 30, ink),
    centeredText('has successfully completed', PAGE_HEIGHT - 270, 'F1', 'Helvetica', 13, muted),
    centeredText(input.courseTitle, PAGE_HEIGHT - 305, 'F2', 'Times-Bold', 22, maroon),
    centeredText(issuedLabel, PAGE_HEIGHT - 345, 'F1', 'Helvetica', 11, muted),
    centeredText(`Verification code: ${input.verificationCode}`, 90, 'F1', 'Helvetica', 10, muted),
    centeredText(input.verifyUrl, 72, 'F1', 'Helvetica', 10, muted),
  ].join('\n')

  const writer = new PdfWriter()
  const catalogObj = writer.addObject('<< /Type /Catalog /Pages 2 0 R >>')
  writer.addObject('<< /Type /Pages /Kids [3 0 R] /Count 1 >>')
  writer.addObject(
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] ` +
      '/Resources << /Font << /F1 4 0 R /F2 5 0 R /F3 6 0 R >> >> /Contents 7 0 R >>',
  )
  writer.addObject('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  writer.addObject('<< /Type /Font /Subtype /Type1 /BaseFont /Times-Bold >>')
  writer.addObject('<< /Type /Font /Subtype /Type1 /BaseFont /Times-Italic >>')
  writer.addStreamObject({}, content)

  return writer.build(catalogObj)
}
