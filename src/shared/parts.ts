import { findFootnotes } from './footnotes.ts'

/** Drops a leading ---properties--- block. */
export const body = (text: string) => text.replace(/^---\n[\s\S]*?\n---(?:\n|$)/, '')

interface Line {
  from: number
  to: number
  text: string
  /** Inside a code block or the properties, where nothing counts as a heading. */
  raw: boolean
  /** 1 to 6 for a heading. */
  level: number
  title: string
}

function linesOf(text: string): Line[] {
  const out: Line[] = []
  const props = text.length - body(text).length
  let fence = ''
  let at = 0
  for (const t of text.split('\n')) {
    const l: Line = { from: at, to: at + t.length, text: t, raw: at < props, level: 0, title: '' }
    at = l.to + 1
    out.push(l)
    if (l.raw) continue
    const mark = t.match(/^[> \t]*(`{3,}|~{3,})(.*)$/)
    if (fence) {
      l.raw = true
      if (mark && mark[1]!.startsWith(fence) && !mark[2]!.trim()) fence = ''
      continue
    }
    if (mark && !(mark[1]![0] === '`' && mark[2]!.includes('`'))) {
      fence = mark[1]!
      l.raw = true
      continue
    }
    const h = t.match(/^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/)
    const above = out.at(-2)
    if (h) {
      l.level = h[1]!.length
      l.title = h[2] ?? ''
    } else if (
      /^ {0,3}(=+|-+)[ \t]*$/.test(t) &&
      above?.text.trim() &&
      !above.raw &&
      !above.level &&
      !/^\s*([>|]|[-*+]\s|\d+[.)]\s)/.test(above.text)
    ) {
      above.level = t.includes('=') ? 1 : 2
      above.title = above.text.trim()
    }
  }
  return out
}

/** Every heading's text, as written. */
export const headingsIn = (text: string): string[] =>
  linesOf(text)
    .filter((l) => l.level)
    .map((l) => l.title)

/** The start of a note as plain text, for showing in a list. Headings are left out unless there's nothing else. */
export function excerpt(text: string, max = 400): string {
  const plain = (l: Line) =>
    l.raw
      ? l.text
      : (l.level ? l.title : l.text)
          .replace(/^(?:\s*(?:>|[-*+]\s|\d+[.)]\s))+\s*/, '')
          .replace(/^\[(?:!\w+\][-+]?|[ xX]\](?=\s))/, '')
          .replace(/!\[\[[^\]]*\]\]|!\[[^\]]*\]\([^)]*\)|\[\^[^\]\s]+\]:?/g, '')
          .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1')
          .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
          .replace(/\*\*|==|~~|`/g, '')
          .replace(/(^|[^\p{L}\p{N}*])\*([^\s*](?:[^*]*[^\s*])?)\*/gu, '$1$2')
  const join = (ls: Line[]) => ls.map(plain).join(' ').replace(/\s+/g, ' ').trim()
  // Rules, the lines under headings, and the marks around code say nothing.
  const lines = linesOf(body(text)).filter(
    (l) => !/^\s*(?:([-=*_])(?:\s*\1)+\s*|[> \t]*(?:`{3,}|~{3,}).*)$/.test(l.text),
  )
  const all = join(lines.filter((l) => !l.level)) || join(lines)
  return all.length > max ? `${all.slice(0, max).replace(/\s+\S*$/, '')}…` : all
}

/** Headings are compared by their words, as links leave out the characters that mean something in one. */
const words = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFC')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim()

/** Where a link's heading is: "Heading", "Heading#One under it", or "^id" for a paragraph or list item. */
export function findPart(text: string, heading: string): { from: number; to: number } | null {
  const lines = linesOf(text)
  if (heading.startsWith('^') || heading.includes('#^')) {
    const id = heading.slice(heading.indexOf('^') + 1).toLowerCase()
    const end = (l: Line) => l.text.match(/(?:^|\s)\^([\w-]+)\s*$/)?.[1]?.toLowerCase()
    let last = lines.findIndex((l) => !l.raw && end(l) === id)
    if (last < 0) return null
    const item = lines[last]!.text.match(/^\s*(?:[-*+]|\d+[.)])\s/)
    let first = last
    if (item) {
      // A list item, with what's under it.
      const indent = (l: Line) => l.text.search(/\S/)
      while (lines[last + 1]?.text.trim() && indent(lines[last + 1]!) > indent(lines[first]!)) last++
    } else {
      // On a line of its own, it's about what comes before.
      if (/^\s*\^/.test(lines[last]!.text)) while (first > 0 && !lines[first - 1]!.text.trim()) first--
      while (first > 0 && lines[first - 1]!.text.trim() && !lines[first - 1]!.level) first--
    }
    return { from: lines[first]!.from, to: lines[last]!.to }
  }
  let from = 0
  let to = lines.length
  for (const part of heading.split('#').filter((p) => p.trim())) {
    const want = words(part)
    const is = (l: Line) =>
      l.level && (want ? words(l.title) === want : l.title.trim().toLowerCase() === part.trim().toLowerCase())
    const at = lines.findIndex((l, i) => i >= from && i < to && is(l))
    if (at < 0) return null
    const next = lines.findIndex((l, i) => i > at && i < to && l.level && l.level <= lines[at]!.level)
    if (next >= 0) to = next
    from = at
  }
  return { from: lines[from]!.from, to: lines[to - 1]!.to }
}

/** The part of a note that ![[Note#heading]] shows, or null if it isn't there. */
export function cutPart(text: string, heading: string): string | null {
  if (!heading) return body(text).trim()
  const at = findPart(text, heading)
  if (!at) return null
  const part = text.slice(at.from, at.to).trimEnd()
  if (heading.includes('^')) return part.replace(/(^|\s)\^[\w-]+\s*$/gm, '').trimEnd()
  // Footnotes it uses may be written further down.
  const all = findFootnotes(text)
  const mine = findFootnotes(part)
  const missing = [...mine.refs.keys()].filter((l) => !mine.notes.has(l) && all.notes.has(l))
  return part + missing.map((l, i) => `${i ? '\n' : '\n\n'}[^${l}]: ${all.notes.get(l)!.text}`).join('')
}

export const embedKey = (path: string, heading: string) => `${path}#${heading.toLowerCase()}`
/** How deep notes can be shown inside each other. */
export const EMBED_DEPTH = 5
/** The one embed on a line, if that's all there is besides list and quote marks. */
export const EMBED_LINE = /^((?:[ \t]*(?:>|[-*+][ \t]|\d+[.)][ \t]))*[ \t]*)(!\[\[[^[\]\n]+\]\])[ \t]*$/
