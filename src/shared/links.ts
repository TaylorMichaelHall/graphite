import { basename, isMarkdown, titleOf } from './paths.ts'

export interface WikiLink {
  from: number
  to: number
  embed: boolean
  target: string
  heading: string
  alias: string
}

const WIKI = /(!?)\[\[([^[\]\n|#]*)(#[^[\]\n|]*)?(\|[^[\]\n]*)?\]\]/g

export function parseWikiLinks(text: string, offset = 0): WikiLink[] {
  const out: WikiLink[] = []
  for (const m of text.matchAll(WIKI)) {
    const target = m[2]!.trim()
    const heading = (m[3] ?? '').slice(1).trim()
    if (!target && !heading) continue
    out.push({
      from: offset + m.index,
      to: offset + m.index + m[0].length,
      embed: m[1] === '!',
      target,
      heading,
      alias: (m[4] ?? '').slice(1).trim(),
    })
  }
  return out
}

export interface PathLink {
  /** Where the path is, without any <> around it or #heading after it. */
  from: number
  to: number
  /** The path as a file name, with %20 and the like decoded. */
  target: string
  /** Whether it's written as <path>. */
  angled: boolean
}

const PATH =
  /\]\([ \t]*(?:<([^<>\n]*)>|((?:\\.|[^()\s<>\\]|\([^()\n]*\)| (?! *["')]))+))(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'))?[ \t]*\)/g

/** Links and pictures written the standard way, [text](path) and ![text](path). Web addresses are left out. */
export function parsePathLinks(text: string): PathLink[] {
  const out: PathLink[] = []
  for (const m of text.matchAll(PATH)) {
    const angled = m[1] !== undefined
    const raw = (m[1] ?? m[2]!).replace(/#.*$/, '')
    if (!raw || /^([a-z][a-z\d+.-]*:|\/\/)/i.test(raw)) continue
    const from = m.index + m[0].indexOf(angled ? '<' : raw) + (angled ? 1 : 0)
    const target = decode(raw.replace(/\\([!-/:-@[-`{-~])/g, '$1')).replace(/^\.\//, '')
    out.push({ from, to: from + raw.length, target, angled })
  }
  return out
}

function decode(s: string) {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

/** Writes a path so it can go in [text](path). */
export const encodePath = (path: string, angled: boolean) =>
  path.replace(angled ? /[%()<>#?"\\]/g : /[%()<>#?"\\\s]/g, (c) =>
    c === '(' ? '%28' : c === ')' ? '%29' : encodeURIComponent(c),
  )

/**
 * Which of `names` (lower case, with an extension) are written anywhere in a
 * text, however they're written: in HTML, properties, or links that lead nowhere.
 */
export function namesIn(text: string, names: ReadonlySet<string>): Set<string> {
  const out = new Set<string>()
  const longest = Math.max(0, ...[...names].map((n) => n.length))
  const scan = (line: string) => {
    for (const m of line.matchAll(/\.[a-z\d]+/g)) {
      const end = m.index + m[0].length
      for (let i = m.index; i >= Math.max(0, end - longest); i--) {
        const name = line.slice(i, end)
        if (names.has(name)) out.add(name)
      }
    }
  }
  for (const raw of text.split('\n')) {
    if (!raw.includes('.')) continue
    const line = raw.normalize('NFC').toLowerCase()
    scan(line)
    // Each run on its own, so a stray % doesn't stop the rest from being read.
    if (line.includes('%'))
      scan(
        line
          .replace(/(?:%[\da-f]{2})+/g, decode)
          .normalize('NFC')
          .toLowerCase(),
      )
  }
  return out
}

/** Resolves link targets the way Obsidian does: exact path first, then by title. */
export class LinkResolver {
  private byPath = new Map<string, string>()
  private byName = new Map<string, string[]>()

  constructor(paths: Iterable<string>) {
    for (const p of paths) {
      this.byPath.set(p.toLowerCase(), p)
      const names = new Set([basename(p).toLowerCase(), titleOf(p).toLowerCase()])
      for (const n of names) {
        const list = this.byName.get(n)
        if (list) list.push(p)
        else this.byName.set(n, [p])
      }
    }
    for (const list of this.byName.values())
      list.sort((a, b) => +isMarkdown(b) - +isMarkdown(a) || a.length - b.length || (a < b ? -1 : 1))
  }

  resolve(target: string): string | null {
    const t = target.normalize('NFC').replace(/^\/+/, '').toLowerCase()
    if (!t) return null
    const exact = this.byPath.get(t) ?? this.byPath.get(t + '.md')
    if (exact) return exact
    if (t.includes('/')) {
      const tail = this.byName.get(t.slice(t.lastIndexOf('/') + 1)) ?? []
      return tail.find((p) => p.toLowerCase().endsWith('/' + t) || p.toLowerCase().endsWith('/' + t + '.md')) ?? null
    }
    return this.byName.get(t)?.[0] ?? null
  }

  /** Shortest link text that still resolves to `path`. */
  linkText(path: string): string {
    const short = isMarkdown(path) ? titleOf(path) : basename(path)
    if (this.resolve(short) === path) return short
    return isMarkdown(path) ? path.slice(0, -3) : path
  }
}
