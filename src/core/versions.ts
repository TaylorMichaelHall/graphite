/** A version vector: how much of each device's work a version includes. */
export type VV = Record<string, number>

export interface Version {
  v: VV
  /** Object holding the content; null means the file is deleted. */
  b: string | null
  /** When it was written (ms). */
  t: number
  /** Which device wrote it. */
  d: string
  /** Content size in bytes. */
  s: number
  /** Always keep in history: it was replaced by a deletion or a merge. */
  k?: 1
}

export interface Entry extends Version {
  /** Earlier versions, oldest first. */
  h: Version[]
  /** Set on a deletion that was really a rename. */
  m?: string
  /** Every version this includes was deleted for good, so other devices drop their copies too. */
  p?: VV
}

export type Order = 'equal' | 'before' | 'after' | 'concurrent'

export function compare(a: VV, b: VV): Order {
  let less = false
  let more = false
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const x = a[k] ?? 0
    const y = b[k] ?? 0
    if (x < y) less = true
    else if (x > y) more = true
  }
  return less && more ? 'concurrent' : less ? 'before' : more ? 'after' : 'equal'
}

export const includes = (a: VV, b: VV) => {
  const o = compare(a, b)
  return o === 'after' || o === 'equal'
}

export function joinVV(a: VV, b: VV): VV {
  const out: VV = { ...a }
  for (const [k, n] of Object.entries(b)) out[k] = Math.max(out[k] ?? 0, n)
  return out
}

/** Counters follow the clock, so one is never reused even if a vault is restored from a backup. */
export function bump(v: VV, device: string, now: number): VV {
  return { ...v, [device]: Math.max((v[device] ?? 0) + 1, now) }
}

const keyOf = (x: Version) =>
  Object.entries(x.v)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([k, n]) => k + n)
    .join() + x.b

export const strip = (x: Version): Version => ({
  v: x.v,
  b: x.b,
  t: x.t,
  d: x.d,
  s: x.s,
  ...(x.k ? { k: 1 as const } : {}),
})
export const pin = (x: Version): Version => ({ ...strip(x), k: 1 })

/** Leaves out versions that were deleted for good. */
export const unpurged = (versions: Version[], p: VV | undefined) =>
  p ? versions.filter((x) => !includes(p, x.v)) : versions

const SPACING = 10 * 60_000
const KEEP = 40

/**
 * Thins history to roughly one version per ten minutes of one device's work.
 * The newest version from another device always survives: it's what our edits
 * were based on, and a later three-way merge may need it.
 */
export function thin(versions: Version[], self: string): Version[] {
  const unique = new Map<string, Version>()
  for (const x of versions) if (x.b !== null && (x.k || !unique.has(keyOf(x)))) unique.set(keyOf(x), x)
  const sorted = [...unique.values()].sort((a, b) => a.t - b.t)
  const lastForeign = sorted.findLast((x) => x.d !== self)
  const kept: Version[] = []
  for (const x of sorted) {
    const prev = kept.at(-1)
    if (x.k || x === lastForeign || !prev || prev.d !== x.d || x.t - prev.t >= SPACING) kept.push(x)
  }
  if (kept.length <= KEEP) return kept
  const cut = kept.slice(-KEEP)
  if (lastForeign && !cut.includes(lastForeign)) cut[0] = lastForeign
  return cut
}

/**
 * The latest versions that both sides were built on, oldest first. Usually
 * that's one. When two devices merge the same edits at the same time, each edit
 * is in both results, and neither edit includes the other.
 */
export function commonBases(known: Version[], a: VV[], b: VV[]): Version[] {
  const has = (side: VV[], x: Version) => side.some((v) => includes(v, x.v))
  const unique = new Map(known.filter((x) => x.b !== null && has(a, x) && has(b, x)).map((x) => [keyOf(x), x]))
  const shared = [...unique.values()]
  return shared
    .filter((x) => !shared.some((y) => compare(x.v, y.v) === 'before'))
    .sort((x, y) => x.t - y.t || (x.b! < y.b! ? -1 : 1))
}
