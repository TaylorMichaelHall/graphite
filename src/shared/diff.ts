import { diffIndices } from 'node-diff3'

/** Keep adjacent lines together so long unchanged passages cost one DOM node. */
export function lineDiff(before: string, after: string) {
  const a = before ? before.split('\n') : []
  const b = after ? after.split('\n') : []
  if (a.length * b.length > 25_000_000) return null
  const chunks: { kind: 'same' | 'added' | 'removed'; text: string }[] = []
  function append(kind: (typeof chunks)[number]['kind'], lines: string[]) {
    if (lines.length)
      chunks.push({
        kind,
        text: lines.map((line) => (kind === 'same' ? '  ' : kind === 'added' ? '+ ' : '− ') + line).join('\n') + '\n',
      })
  }
  let at = 0
  for (const change of diffIndices(a, b)) {
    const [start, count] = change.buffer1
    append('same', a.slice(at, start))
    append('removed', change.buffer1Content)
    append('added', change.buffer2Content)
    at = start + count
  }
  append('same', a.slice(at))
  return chunks
}
