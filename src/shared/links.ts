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
