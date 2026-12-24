import { fold } from './search.ts'

const CHAR = '[\\p{L}\\p{M}\\p{N}\\p{Extended_Pictographic}\\u200d\\ufe0f_/-]'
/** A tag's name. It needs something besides digits, so #1 isn't a tag. */
export const TAG_NAME = `${CHAR}*[\\p{L}\\p{Extended_Pictographic}_]${CHAR}*`
const WHOLE = new RegExp(`^#${TAG_NAME}$`, 'u')
const INLINE = new RegExp(`(?<=^|[\\s(])#(${TAG_NAME})`, 'gmu')

export interface FoundTag {
  /** Without the #. */
  name: string
  from: number
  to: number
}

export interface TagInfo {
  name: string
  /** Notes with this tag, or one under it. */
  count: number
}

export const isTag = (s: string) => WHOLE.test(s)
/** Whether a tag is `wanted` or is under it, as #work/ideas is under #work. */
export const tagIn = (name: string, wanted: string) => `${fold(name)}/`.startsWith(`${fold(wanted)}/`)

const tidy = (name: string) => name.replace(/\/+/g, '/').replace(/^\/|\/$/g, '')

/** Tags listed under "tags" in the ---properties--- at the top. */
function inProperties(props: string): FoundTag[] {
  const out: FoundTag[] = []
  let at = 0
  let listing = false
  for (const line of props.split('\n')) {
    const key = line.match(/^tags?[ \t]*:/i)
    if (key) listing = true
    else if (listing && !/^\s*-\s|^\s*$/.test(line)) listing = false
    if (listing) {
      const skip = key ? key[0].length : line.match(/^\s*-?\s*/)![0].length
      for (const m of line.slice(skip).matchAll(/[^\s,[\]"'#]+/g))
        if (isTag(`#${m[0]}`))
          out.push({ name: tidy(m[0]), from: at + skip + m.index, to: at + skip + m.index + m[0].length })
    }
    at += line.length + 1
  }
  return out
}

const blank = (s: string) => s.replace(/[^\n]/g, ' ')

/** Every tag in a note and where it is, leaving out code. */
export function findTags(text: string): FoundTag[] {
  const props = text.match(/^---\n[\s\S]*?\n---(?=\n|$)/)?.[0] ?? ''
  if (!props && !text.includes('#')) return []
  const body =
    blank(props) +
    text
      .slice(props.length)
      .replace(/^[> \t]*(`{3,}|~{3,})[^\n]*(?:\n[\s\S]*?(?:^[> \t]*\1[`~]*[ \t]*$|$(?![\s\S]))|$(?![\s\S]))/gm, blank)
      .replace(/(?<!`)(`+)(?!`)[^\n]*?[^`\n]\1(?!`)/g, blank)
  const out = inProperties(props)
  for (const m of body.matchAll(INLINE)) {
    const name = tidy(m[1]!)
    if (name) out.push({ name, from: m.index, to: m.index + m[0].length })
  }
  return out
}

/** Counts notes by tag. A note tagged #work/ideas also counts for #work. */
export function countTags(notes: Iterable<string[]>): TagInfo[] {
  const all = new Map<string, TagInfo>()
  for (const tags of notes) {
    const seen = new Set<string>()
    for (const tag of tags) {
      const parts = tag.split('/')
      for (let i = 1; i <= parts.length; i++) {
        const name = parts.slice(0, i).join('/')
        const key = name.toLowerCase()
        if (seen.has(key)) continue
        seen.add(key)
        const t = all.get(key)
        if (t) t.count++
        else all.set(key, { name, count: 1 })
      }
    }
  }
  const collate = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare
  // Compared part by part, so everything under a tag stays right below it.
  return [...all.values()].sort((a, b) => {
    const [x, y] = [a.name.split('/'), b.name.split('/')]
    for (let i = 0; i < Math.min(x.length, y.length); i++) {
      const c = collate(x[i]!, y[i]!)
      if (c) return c
    }
    return x.length - y.length
  })
}
