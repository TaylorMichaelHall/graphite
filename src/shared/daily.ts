import { basename, checkName, dirname, isMarkdown, join } from './paths.ts'

/** Where daily notes live and how they're named. */
export interface DailyNames {
  dailyFolder: string
  dailyFormat: string
}

export const ISO = 'YYYY-MM-DD'
export const DAILY_FORMATS = [
  ISO,
  'YYYY-MM-DD dddd',
  'YYYY/MM/YYYY-MM-DD',
  'YYYYMMDD',
  'DD-MM-YYYY',
  'MM-DD-YYYY',
  'DD.MM.YYYY',
  'D MMMM YYYY',
  'MMMM D, YYYY',
]

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const pad = (n: number, w = 2) => String(n).padStart(w, '0')
const ordinal = (n: number) => n + (n % 100 >= 11 && n % 100 <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'))

type Part = 'y' | 'm' | 'd'
/** The same codes Obsidian uses. Names are always English, so every device agrees on them. */
const CODES: Record<string, { write: (d: Date) => string; match: string; part?: Part; names?: string[] }> = {
  YYYY: { write: (d) => pad(d.getFullYear(), 4), match: '\\d{4}', part: 'y' },
  MMMM: { write: (d) => MONTHS[d.getMonth()]!, match: '[A-Za-z]+', part: 'm', names: MONTHS },
  MMM: {
    write: (d) => MONTHS[d.getMonth()]!.slice(0, 3),
    match: '[A-Za-z]{3}',
    part: 'm',
    names: MONTHS.map((m) => m.slice(0, 3)),
  },
  MM: { write: (d) => pad(d.getMonth() + 1), match: '\\d{2}', part: 'm' },
  M: { write: (d) => String(d.getMonth() + 1), match: '\\d{1,2}', part: 'm' },
  DD: { write: (d) => pad(d.getDate()), match: '\\d{2}', part: 'd' },
  Do: { write: (d) => ordinal(d.getDate()), match: '\\d{1,2}(?:st|nd|rd|th)', part: 'd' },
  D: { write: (d) => String(d.getDate()), match: '\\d{1,2}', part: 'd' },
  dddd: { write: (d) => DAYS[d.getDay()]!, match: '[A-Za-z]+' },
  ddd: { write: (d) => DAYS[d.getDay()]!.slice(0, 3), match: '[A-Za-z]{3}' },
}

interface Format {
  write(d: Date): string
  read(name: string): Date | null
}

/** Reads a format, or throws a message saying what's wrong with it. */
export function parseFormat(format: string): Format {
  const pieces = [...format.matchAll(/\[([^\]]*)\]|YYYY|MMMM|MMM|MM|M|DD|Do|D|dddd|ddd|[\s\S]/gu)].map((m) => {
    const code = m[1] === undefined ? CODES[m[0]] : undefined
    if (!code && m[1] === undefined && /\p{L}/u.test(m[0]))
      throw new Error(`“${m[0]}” isn’t a date code. Put words in [square brackets].`)
    return code ?? m[1] ?? m[0]
  })
  const parts = pieces.flatMap((p) => (typeof p === 'string' || !p.part ? [] : [p]))
  for (const [part, name, code] of [
    ['y', 'year', 'YYYY'],
    ['m', 'month', 'MM'],
    ['d', 'day', 'DD'],
  ] as const)
    if (!parts.some((p) => p.part === part))
      throw new Error(`Include the ${name} (${code}), so each day gets its own note.`)
  const re = new RegExp(
    `^${pieces.map((p) => (typeof p === 'string' ? p.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&') : p.part ? `(${p.match})` : p.match)).join('')}$`,
    'u',
  )
  const write = (d: Date) => pieces.map((p) => (typeof p === 'string' ? p : p.write(d))).join('')
  const read = (name: string) => {
    const m = name.match(re)
    if (!m) return null
    const got = { y: 0, m: 0, d: 0 }
    for (const [i, p] of parts.entries())
      got[p.part!] = p.names ? p.names.indexOf(m[i + 1]!) + 1 : Number.parseInt(m[i + 1]!, 10)
    const d = new Date(2000, 0, 1)
    d.setFullYear(got.y, got.m - 1, got.d)
    // Writing it back catches dates that don't exist, wrong weekdays and disagreeing parts.
    return write(d) === name ? d : null
  }
  // Every day must survive being written and read back, as a name any computer can store.
  for (let i = 0; i < 366; i++) {
    const d = new Date(2024, 0, 1 + i)
    const name = write(d)
    if (checkName(name) !== name || name.split('/').some((s) => s.startsWith('.') || s.endsWith('.')))
      throw new Error('That wouldn’t make a usable file name.')
    if (read(name)?.getTime() !== d.getTime())
      throw new Error('Some days would get the same name. Put something between the numbers.')
  }
  return { write, read }
}

const cache = new Map<string, Format | null>()
function lookup(format: string): Format {
  if (!cache.has(format)) {
    try {
      cache.set(format, parseFormat(format))
    } catch {
      cache.set(format, null)
    }
  }
  return cache.get(format) ?? lookup(ISO)
}

export const isFormat = (format: string) => format === ISO || lookup(format) !== lookup(ISO)
export const isoDate = (d: Date) => lookup(ISO).write(d)
export const cleanFolder = (folder: string) =>
  folder
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean)
    .join('/')

export const dailyPath = (n: DailyNames, d: Date): string =>
  join(cleanFolder(n.dailyFolder), `${lookup(n.dailyFormat).write(d)}.md`)

/** Reads a day from a file name alone. Null if the format's last part doesn't say which day it is. */
function readLast(format: string, name: string): Date | null {
  const last = basename(format)
  return isFormat(last) ? lookup(last).read(name) : null
}

/** The date of a daily note, or null if the path isn't one. Days can be filed in subfolders, such as one per year. */
export function dateOfDaily(n: DailyNames, path: string): Date | null {
  const folder = cleanFolder(n.dailyFolder)
  if (!isMarkdown(path) || (folder && !path.startsWith(folder + '/'))) return null
  const rest = path.slice(folder ? folder.length + 1 : 0, -3)
  const exact = lookup(n.dailyFormat).read(rest)
  if (exact) return exact
  const d = readLast(n.dailyFormat, basename(rest))
  // When days live at the top of the vault, dated files in other folders are other things.
  if (d && !folder && rest.includes('/') && rest.split('/')[0] !== String(d.getFullYear())) return null
  return d
}

/** Where each written day is, by its YYYY-MM-DD date. The usual place wins if a day is there twice. */
export function dailyFiles(paths: string[], n: DailyNames): Map<string, string> {
  const out = new Map<string, string>()
  for (const p of paths) {
    const d = dateOfDaily(n, p)
    if (d && (!out.has(isoDate(d)) || p === dailyPath(n, d))) out.set(isoDate(d), p)
  }
  return out
}

/** Daily notes for the same date in the years before `day`, latest first. */
export function earlierYears(paths: string[], n: DailyNames, day: Date): { day: Date; path: string }[] {
  return [...dailyFiles(paths, n).values()]
    .map((path) => ({ day: dateOfDaily(n, path)!, path }))
    .filter(
      (x) =>
        x.day.getMonth() === day.getMonth() &&
        x.day.getDate() === day.getDate() &&
        x.day.getFullYear() < day.getFullYear(),
    )
    .sort((a, b) => b.day.getTime() - a.day.getTime())
}

/** The day a link or typed name means: in the chosen format, by its last part alone, or as YYYY-MM-DD. */
export function dayNamed(n: DailyNames, name: string): Date | null {
  const whole = lookup(n.dailyFormat).read(name) ?? lookup(ISO).read(name)
  if (whole || !n.dailyFormat.includes('/') || name.includes('/')) return whole
  return readLast(n.dailyFormat, name)
}

/** The renames that bring existing daily notes to a new format. Notes filed in subfolders stay in them, and notes whose new name is taken stay put. */
export function planFormat(
  paths: string[],
  n: DailyNames,
  format: string,
): { moves: [from: string, to: string][]; blocked: string[] } {
  const next = { ...n, dailyFormat: format }
  let moves = paths.flatMap((p): [string, string][] => {
    const d = dateOfDaily(n, p)
    if (!d) return []
    const usual = dailyPath(next, d)
    const filed = p !== dailyPath(n, d) && isFormat(basename(format))
    const to = filed ? join(dirname(p), basename(usual)) : usual
    return to !== p ? [[p, to]] : []
  })
  const blocked: string[] = []
  for (;;) {
    const moving = new Set(moves.map(([a]) => a))
    const staying = new Set(paths.filter((p) => !moving.has(p)).map((p) => p.toLowerCase()))
    const stuck = moves.filter(([, b]) => staying.has(b.toLowerCase()))
    if (!stuck.length) return { moves, blocked }
    blocked.push(...stuck.map(([a]) => a))
    moves = moves.filter((m) => !stuck.includes(m))
  }
}
