import { type DailyNames, dailyFiles, isoDate } from './daily.ts'

export interface NoteStats {
  path: string
  words: number
  links: string[]
}

export function connections(notes: NoteStats[]) {
  const incoming = new Map<string, string[]>(notes.map((n) => [n.path, []]))
  const byPath = new Map(notes.map((n) => [n.path, n]))
  let links = 0
  for (const n of notes)
    for (const to of n.links) {
      incoming.get(to)!.push(n.path)
      links++
    }
  const ranked = [...notes].sort(
    (a, b) =>
      incoming.get(b.path)!.length - incoming.get(a.path)!.length ||
      b.links.length - a.links.length ||
      a.path.localeCompare(b.path),
  )
  const isolated = ranked.filter((n) => !n.links.length && !incoming.get(n.path)!.length)
  return { incoming, byPath, ranked, links, isolated }
}

export function related(graph: ReturnType<typeof connections>, path: string) {
  const { incoming, byPath } = graph
  const sources = incoming.get(path)!
  const targets = byPath.get(path)!.links
  const direct = new Set([path, ...sources, ...targets])
  const matches = new Map<string, { path: string; shared: string[]; together: string[] }>()
  const add = (other: string, via: string, kind: 'shared' | 'together') => {
    if (direct.has(other)) return
    const m = matches.get(other) ?? { path: other, shared: [], together: [] }
    m[kind].push(via)
    matches.set(other, m)
  }
  for (const to of targets) for (const other of incoming.get(to)!) add(other, to, 'shared')
  for (const from of sources) for (const other of byPath.get(from)!.links) add(other, from, 'together')
  const score = (m: { shared: string[]; together: string[] }) => m.shared.length + m.together.length
  return [...matches.values()].sort((a, b) => score(b) - score(a) || a.path.localeCompare(b.path))
}

export function journalEntries(notes: NoteStats[], daily: DailyNames) {
  const byPath = new Map(notes.map((n) => [n.path, n]))
  const days = dailyFiles([...byPath.keys()], daily)
  return new Map([...days].map(([iso, path]) => [iso, byPath.get(path)!]))
}

export function journalYear(entries: Map<string, NoteStats>, year: number) {
  const months = Array.from({ length: 12 }, () => ({ days: 0, words: 0 }))
  const references = new Map<string, number[]>()
  let words = 0,
    active = 0,
    run = 0,
    longest = 0
  const days = []
  for (let i = 1; ; i++) {
    const date = new Date(year, 0, i)
    if (date.getFullYear() !== year) break
    const iso = isoDate(date)
    const note = entries.get(iso)
    days.push({ iso, date, note })
    if (!note?.words) {
      run = 0
      continue
    }
    active++
    words += note.words
    longest = Math.max(longest, ++run)
    const month = date.getMonth()
    months[month]!.days++
    months[month]!.words += note.words
    for (const path of note.links) {
      const counts = references.get(path) ?? Array<number>(12).fill(0)
      counts[month] = counts[month]! + 1
      references.set(path, counts)
    }
  }
  const topics = [...references]
    .map(([path, counts]) => ({ path, counts, total: counts.reduce((a, b) => a + b, 0) }))
    .sort((a, b) => b.total - a.total || a.path.localeCompare(b.path))
  return { days, months, active, words, longest, topics }
}
