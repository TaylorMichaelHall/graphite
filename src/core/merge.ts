import { diff3Merge, diffIndices } from 'node-diff3'

/**
 * Three-way merge that never drops text. Edits to different lines, or to
 * different words of one line, combine. Where both sides rewrote the same
 * words, both versions of the line are kept, `a` first.
 */
export function mergeText(base: string | null, a: string, b: string): string {
  if (a === b) return a
  if (base === a) return b
  if (base === b) return a
  const A = a.split('\n')
  const B = b.split('\n')
  const O = base === null ? commonLines(A, B) : base.split('\n')
  const out: string[] = []
  for (const part of diff3Merge(A, O, B, { excludeFalseConflicts: true })) {
    if (part.ok) out.push(...part.ok)
    else if (part.conflict) out.push(...resolve(part.conflict.a, part.conflict.o, part.conflict.b))
  }
  return out.join('\n')
}

function commonLines(a: string[], b: string[]): string[] {
  const out: string[] = []
  let at = 0
  for (const d of diffIndices(a, b)) {
    out.push(...a.slice(at, d.buffer1[0]))
    at = d.buffer1[0] + d.buffer1[1]
  }
  out.push(...a.slice(at))
  return out
}

function resolve(a: string[], o: string[], b: string[]): string[] {
  const x = a.join('\n')
  const y = b.join('\n')
  // One side holds everything the other has, e.g. the same sentence further along.
  if (holds(x, y)) return a
  if (holds(y, x)) return b
  if (o.length) {
    const words = mergeWords(o.join('\n'), x, y)
    if (words !== null) return words.split('\n')
  }
  return [...a, ...b]
}

/** Whether `x` contains `y` as whole words: “Call Anne” doesn't hold “Call Ann”. */
function holds(x: string, y: string): boolean {
  if (!y) return true
  const word = /[\p{L}\p{N}_]/u
  for (let at = x.indexOf(y); at >= 0; at = x.indexOf(y, at + 1)) {
    const before = at > 0 && word.test(x[at - 1]!) && word.test(y[0]!)
    const after = at + y.length < x.length && word.test(x[at + y.length]!) && word.test(y.at(-1)!)
    if (!before && !after) return true
  }
  return false
}

const tokens = (s: string) => s.match(/\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) ?? []

function mergeWords(o: string, a: string, b: string): string | null {
  const [O, A, B] = [tokens(o), tokens(a), tokens(b)]
  // Past this size word diffing gets slow, and keeping both is always safe.
  if (O.length * Math.max(A.length, B.length) > 25_000_000) return null
  const out: string[] = []
  for (const part of diff3Merge(A, O, B, { excludeFalseConflicts: true })) {
    if (part.ok) out.push(...part.ok)
    else return null
  }
  return out.join('')
}

/** Merges settings key by key; where both sides changed a key, `newer` wins. */
export function mergeJson(base: string | null, older: string, newer: string): string {
  const read = (s: string | null): Record<string, unknown> => {
    try {
      const v = JSON.parse(s ?? '{}')
      return v && typeof v === 'object' && !Array.isArray(v) ? v : {}
    } catch {
      return {}
    }
  }
  const [o, a, b] = [read(base), read(older), read(newer)]
  const same = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y)
  const out: Record<string, unknown> = {}
  for (const k of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
    const v = base !== null && same(b[k], o[k]) ? a[k] : k in b || base !== null ? b[k] : a[k]
    if (v !== undefined) out[k] = v
  }
  return JSON.stringify(out, null, 2)
}
