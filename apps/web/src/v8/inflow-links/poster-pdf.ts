const MM_TO_POINT = 72 / 25.4

/** 1枚の JPEG を紙いっぱいに置いた、1ページの PDF を作る。 */
export function jpegToPdf(jpeg: Uint8Array, { pixels, mm }: { pixels: [number, number]; mm: [number, number] }): Blob {
  const encoder = new TextEncoder()
  const [width, height] = mm.map((value) => (value * MM_TO_POINT).toFixed(2))
  const content = `q ${width} 0 0 ${height} 0 0 cm /Poster Do Q`
  const objects: (string | Uint8Array)[][] = [
    ['<< /Type /Catalog /Pages 2 0 R >>'],
    ['<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /XObject << /Poster 4 0 R >> >> /Contents 5 0 R >>`],
    [`<< /Type /XObject /Subtype /Image /Width ${pixels[0]} /Height ${pixels[1]} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`, jpeg, '\nendstream'],
    [`<< /Length ${content.length} >>\nstream\n${content}\nendstream`],
  ]
  const parts: Uint8Array[] = []
  let length = 0
  const push = (part: string | Uint8Array) => {
    const bytes = typeof part === 'string' ? encoder.encode(part) : part
    parts.push(bytes)
    length += bytes.length
  }
  push('%PDF-1.4\n')
  const offsets = objects.map((body, index) => {
    const offset = length
    push(`${index + 1} 0 obj\n`)
    body.forEach(push)
    push('\nendobj\n')
    return offset
  })
  const xref = length
  push(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`)
  offsets.forEach((offset) => push(`${String(offset).padStart(10, '0')} 00000 n \n`))
  push(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`)
  const file = new Uint8Array(length)
  let position = 0
  parts.forEach((part) => { file.set(part, position); position += part.length })
  return new Blob([file], { type: 'application/pdf' })
}
