/** Seconds of a quiet tone, with a comment to look for on disk. */
export function wav(seconds) {
  const rate = 8000
  const samples = Buffer.from(Array.from({ length: rate * seconds }, (_, i) => 128 + 8 * Math.sin(i / 3)))
  const chunk = (name, data) => {
    const head = Buffer.alloc(8)
    head.write(name, 'latin1')
    head.writeUInt32LE(data.length, 4)
    return Buffer.concat([head, data])
  }
  const format = Buffer.alloc(16)
  format.writeUInt16LE(1, 0)
  format.writeUInt16LE(1, 2)
  format.writeUInt32LE(rate, 4)
  format.writeUInt32LE(rate, 8)
  format.writeUInt16LE(1, 12)
  format.writeUInt16LE(8, 14)
  const about = Buffer.concat([Buffer.from('INFO'), chunk('ICMT', Buffer.from('XYZZYSOUND\0\0'))])
  return chunk(
    'RIFF',
    Buffer.concat([Buffer.from('WAVE'), chunk('fmt ', format), chunk('LIST', about), chunk('data', samples)]),
  )
}

/** A PDF with a line of text on each page. */
export function pdf(...pages) {
  const line = (t) => `BT /F 24 Tf 30 340 Td (${t}) Tj ET`
  const kids = pages.map((_, i) => `${4 + i * 2} 0 R`)
  const objects = [
    '<</Type/Catalog/Pages 2 0 R>>',
    `<</Type/Pages/Kids[${kids.join(' ')}]/Count ${pages.length}>>`,
    '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>',
    ...pages.flatMap((t, i) => [
      `<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 400]/Contents ${5 + i * 2} 0 R/Resources<</Font<</F 3 0 R>>>>>>`,
      `<</Length ${line(t).length}>>stream\n${line(t)}\nendstream`,
    ]),
  ]
  let out = '%PDF-1.7\n'
  let table = '0000000000 65535 f \n'
  for (const [i, o] of objects.entries()) {
    table += `${String(out.length).padStart(10, '0')} 00000 n \n`
    out += `${i + 1} 0 obj\n${o}\nendobj\n`
  }
  const size = objects.length + 1
  return Buffer.from(
    `${out}xref\n0 ${size}\n${table}trailer<</Size ${size}/Root 1 0 R>>\nstartxref\n${out.length}\n%%EOF`,
  )
}
