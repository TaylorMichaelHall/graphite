import type { LanguageDescription, LanguageSupport } from '@codemirror/language'
import { highlightTree, tagHighlighter } from '@lezer/highlight'
import type { CodeKind } from '../shared/code.ts'
import { CODE_KINDS } from '../shared/code.ts'
import { findLanguage } from '../shared/languages.ts'

export interface Span {
  text: string
  kind: CodeKind | null
}
/** Splits code into coloured parts, or returns null for a language that isn't known. */
export type Highlighter = (code: string, info: string) => Span[] | null

const style = tagHighlighter(
  Object.entries(CODE_KINDS).flatMap(([kind, tags]) => tags.map((tag) => ({ tag, class: kind }))),
)
const FENCE = /^[^\n`~]*(?:`{3,}|~{3,})[ \t]*([^\s`]+)/gm

/** Loads the languages used in these notes. */
export async function highlighter(texts: Iterable<string>): Promise<Highlighter> {
  const names = new Set<string>()
  for (const text of texts) for (const m of text.matchAll(FENCE)) names.add(m[1]!)
  const wanted = new Set<LanguageDescription>()
  for (const name of names) {
    const l = findLanguage(name)
    if (l) wanted.add(l)
  }
  const loaded = new Map<LanguageDescription, LanguageSupport>()
  await Promise.all(
    [...wanted].map((l) =>
      l.load().then(
        (s) => void loaded.set(l, s),
        () => {},
      ),
    ),
  )
  return (code, info) => {
    const l = findLanguage(info)
    const support = l && loaded.get(l)
    if (!support) return null
    const out: Span[] = []
    let at = 0
    const add = (to: number, kind: CodeKind | null) => {
      if (to > at) out.push({ text: code.slice(at, to), kind })
      at = Math.max(at, to)
    }
    try {
      highlightTree(support.language.parser.parse(code), style, (from, to, kind) => {
        add(from, null)
        add(to, kind.split(' ')[0] as CodeKind)
      })
    } catch {
      // Plain code is better than no export.
      return null
    }
    add(code.length, null)
    return out
  }
}
