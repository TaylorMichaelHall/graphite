import { parser } from '@lezer/markdown'
import { LinkResolver, parsePathLinks, parseWikiLinks } from '../shared/links.ts'
import { isHidden, isMarkdown } from '../shared/paths.ts'
import type { NoteStats } from '../shared/statistics.ts'
import type { FileInfo } from '../shared/types.ts'

/** Keep code examples out of the link counts. Newlines prevent joins across code. */
function prose(text: string) {
  const parts: string[] = []
  let start = 0
  parser.parse(text).iterate({
    enter({ name, from, to }) {
      if (name === 'FencedCode' || name === 'CodeBlock' || name === 'InlineCode') {
        parts.push(text.slice(start, from))
        start = to
        return false
      }
    },
  })
  return parts.length ? [...parts, text.slice(start)].join('\n') : text
}

export function noteStatistics(files: FileInfo[], texts: ReadonlyMap<string, string>): NoteStats[] {
  const resolver = new LinkResolver(files.map((f) => f.path))
  const notes = files.filter((f) => isMarkdown(f.path) && !isHidden(f.path) && !f.path.startsWith('Templates/'))
  const visible = new Set(notes.map((f) => f.path))
  return notes.map(({ path, words, blob }) => {
    const text = texts.get(blob) ?? ''
    const links = new Set<string>()
    if (text.includes('[[') || text.includes('](')) {
      const source = prose(text)
      for (const link of [...parseWikiLinks(source), ...parsePathLinks(source)]) {
        const to = resolver.resolve(link.target)
        if (to && to !== path && visible.has(to)) links.add(to)
      }
    }
    return { path, words, links: [...links] }
  })
}
