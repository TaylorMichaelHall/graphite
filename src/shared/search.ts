import { isoDate } from './daily.ts'

export interface SavedSearch {
  q: string
  filter: SearchFilter
  when: string
}

/** Limits a search to a folder, or to days written as YYYY-MM-DD. Empty means no limit. */
export interface SearchFilter {
  folder: string
  from: string
  to: string
}
export const NO_FILTER: SearchFilter = { folder: '', from: '', to: '' }

/** Makes text easy to match: no capitals, accents or curly quotes. */
export function fold(s: string): string {
  const low = s.toLowerCase()
  if (/^[\0-\x7f]*$/.test(low)) return low
  return low
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[‘’]/g, "'")
    .replace(/[“”„]/g, '"')
    .replace(/ς/g, 'σ')
}

/** What to look for: single words, and anything in "quotes" as one piece. */
export function parseQuery(query: string): string[] {
  const out: string[] = []
  // A quote that's still being typed runs to the end.
  for (const m of fold(query).matchAll(/"([^"]*)(?:"|$)|[^\s"]+/g)) {
    const term = m[1] === undefined ? m[0] : m[1].trim().replace(/\s+/g, ' ')
    if (term && !out.includes(term)) out.push(term)
  }
  return out
}

/** Finds a folded term in a line, giving its place in the line as written. */
export function locate(line: string, term: string): { from: number; to: number } | null {
  let folded = ''
  const at: number[] = []
  let i = 0
  for (const ch of line) {
    const f = fold(ch)
    for (let n = 0; n < f.length; n++) at.push(i)
    folded += f
    i += ch.length
  }
  const start = folded.indexOf(term)
  if (start < 0) return null
  return { from: at[start]!, to: at[start + term.length] ?? line.length }
}

/** Recompute rolling ranges when reopening a saved search. */
export function datedFilter(filter: SearchFilter, when: string, now = new Date()): SearchFilter {
  if (when === 'custom') return filter
  if (!when) return { ...filter, from: '', to: '' }
  const days = when === 'week' ? 7 : when === 'month' ? 30 : when === 'year' ? 365 : 0
  if (days)
    return { ...filter, from: isoDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - days)), to: '' }
  return { ...filter, from: when.padStart(4, '0') + '-01-01', to: when.padStart(4, '0') + '-12-31' }
}

export function searchKey({ q, filter, when }: SavedSearch) {
  return JSON.stringify([q, filter.folder, when, ...(when === 'custom' ? [filter.from, filter.to] : [])])
}

export function searchLabel({ q, filter, when }: SavedSearch) {
  const dates =
    when === 'custom'
      ? [filter.from || '…', filter.to || '…'].join(' – ')
      : ['week', 'month', 'year'].includes(when)
        ? 'Past ' + when
        : when
  return [q, filter.folder, dates].filter(Boolean).join(' · ')
}
