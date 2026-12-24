import MarkdownIt from 'markdown-it'
import footnotes from 'markdown-it-footnote'
import { parseCallout } from '../shared/callouts.ts'
import { parseWikiLinks } from '../shared/links.ts'

export interface RenderEnv {
  /** Where a link to a note or file should go, or null to show plain text. */
  href(target: string, heading: string): string | null
  /** Source for a picture in the vault, or null if it isn't there. */
  image(target: string): string | null
  /** Put before heading ids, to keep them apart when notes share a page. */
  idPrefix?: string
  /** Show the insides of closed callouts, for paper. */
  unfold?: boolean
  [other: string]: unknown
}

/** Turns notes into HTML for exports. Raw HTML in a note is shown as text, never run. */
export const md = new MarkdownIt({ html: false, linkify: true, breaks: true }).use(footnotes)

const isWeb = (s: string) => /^[a-z][a-z0-9+.-]*:/i.test(s)

md.inline.ruler.before('link', 'wikilink', (state, silent) => {
  const m = state.src.slice(state.pos).match(/^!?\[\[[^[\]\n]+\]\]/)
  if (!m) return false
  const l = parseWikiLinks(m[0])[0]
  if (!l) return false
  if (!silent) {
    const env = state.env as unknown as RenderEnv
    const src = l.embed ? env.image(l.target) : null
    if (src !== null) {
      const t = state.push('image', 'img', 0)
      t.attrs = [
        ['src', src],
        ['alt', ''],
      ]
      t.children = []
      t.content = l.target
      t.meta = { target: l.target, resolved: true }
      if (/^\d+$/.test(l.alias)) t.attrs.push(['width', l.alias])
    } else {
      const href = env.href(l.target, l.heading)
      if (href) state.push('link_open', 'a', 1).attrs = [['href', href]]
      state.push('text', '', 0).content =
        l.alias || (l.target && l.heading ? `${l.target}, ${l.heading}` : l.target || l.heading)
      if (href) state.push('link_close', 'a', -1)
    }
  }
  state.pos += m[0].length
  return true
})

md.inline.ruler.before('emphasis', 'highlight', (state, silent) => {
  const m = state.src.slice(state.pos).match(/^==(?=\S)(.+?)(?<=\S)==(?!=)/)
  if (!m) return false
  if (!silent) {
    const max = state.posMax
    state.push('mark_open', 'mark', 1)
    state.pos += 2
    state.posMax = state.pos + m[1]!.length
    state.md.inline.tokenize(state)
    state.pos = state.posMax
    state.posMax = max
    state.push('mark_close', 'mark', -1)
    state.pos += 2
  } else state.pos += m[0].length
  return true
})

/** Quotes starting with [!type] become boxes with a title. */
md.core.ruler.after('block', 'callouts', (state) => {
  const ts = state.tokens
  for (let i = 0; i < ts.length; i++) {
    const text = ts[i + 2]
    if (ts[i]!.type !== 'blockquote_open' || text?.type !== 'inline') continue
    const end = text.content.indexOf('\n')
    const c = parseCallout(end < 0 ? text.content : text.content.slice(0, end))
    if (!c) continue
    const open = (state.env as unknown as RenderEnv).unfold || c.fold !== '-'
    const box = c.fold ? 'details' : 'div'
    const attrs: [string, string][] = [['class', `callout ${c.color}`]]
    if (box === 'details' && open) attrs.push(['open', ''])
    let depth = 0
    for (let j = i; j < ts.length; j++) {
      if (ts[j]!.type === 'blockquote_open') depth++
      else if (ts[j]!.type === 'blockquote_close' && --depth === 0) {
        ts[j]!.tag = box
        break
      }
    }
    ts[i]!.tag = box
    ts[i]!.attrs = attrs
    const tag = c.fold ? 'summary' : 'p'
    const head = new state.Token('paragraph_open', tag, 1)
    head.block = true
    head.attrs = [['class', 'callout-title']]
    const title = new state.Token('inline', '', 0)
    title.content = c.title || c.name
    title.children = []
    title.meta = { title: true }
    const close = new state.Token('paragraph_close', tag, -1)
    close.block = true
    text.content = end < 0 ? '' : text.content.slice(end + 1)
    if (text.content) ts.splice(i + 1, 0, head, title, close)
    else ts.splice(i + 1, 3, head, title, close)
  }
})

md.core.ruler.after('inline', 'journal', (state) => {
  const env = state.env as unknown as RenderEnv
  state.tokens.forEach((t, i) => {
    if (t.type !== 'inline') return
    // Checkboxes
    const first = t.children?.[0]
    const task =
      first?.type === 'text' && state.tokens[i - 2]?.type === 'list_item_open' && first.content.match(/^\[([ xX])\] /)
    if (task) {
      first.content = first.content.slice(4)
      const box = new state.Token('checkbox', '', 0)
      box.meta = { checked: task[1] !== ' ' }
      t.children!.unshift(box)
      state.tokens[i - 2]!.attrJoin('class', 'task')
    }
    // Ordinary markdown links and pictures that point inside the vault
    for (const c of t.children ?? []) {
      const attr = c.type === 'image' ? 'src' : c.type === 'link_open' ? 'href' : null
      if (!attr || c.meta?.resolved) continue
      let to = String(c.attrGet(attr) ?? '')
      if (isWeb(to) || to.startsWith('#')) continue
      try {
        to = decodeURIComponent(to)
      } catch {
        /* not encoded */
      }
      const [file, heading = ''] = to.replace(/^\.\//, '').split('#')
      const found = attr === 'src' ? env.image(file!) : env.href(file!, heading)
      if (found) c.attrSet(attr, found)
      if (attr === 'src') c.meta = { target: file }
    }
  })
})
md.renderer.rules.checkbox = (ts, i) => `<input type="checkbox" disabled${ts[i]!.meta?.checked ? ' checked' : ''}> `
md.renderer.rules.mark_open = () => '<mark>'
md.renderer.rules.mark_close = () => '</mark>'

export const slug = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '')
md.renderer.rules.heading_open = (ts, i, _o, env) => {
  const text = ts[i + 1]!.children!.map((c) => c.content).join('')
  return `<${ts[i]!.tag} id="${md.utils.escapeHtml(((env as unknown as RenderEnv).idPrefix ?? '') + slug(text))}">`
}

/** Drops a leading ---properties--- block. */
export const body = (text: string) => text.replace(/^---\n[\s\S]*?\n---(?:\n|$)/, '')

export const toHtml = (text: string, env: RenderEnv) =>
  md.render(body(text), { ...env, docId: env.idPrefix?.replace(/-$/, '') })

/** Rewrites [[links]] as standard markdown, for apps that don't know them. */
export function plainLinks(text: string, env: RenderEnv): string {
  let out = ''
  let at = 0
  for (const l of parseWikiLinks(text)) {
    const to = l.embed ? env.image(l.target) : env.href(l.target, l.heading)
    const label = (/^\d+$/.test(l.alias) && l.embed ? '' : l.alias) || l.target || l.heading
    out += text.slice(at, l.from) + (to ? `${l.embed ? '!' : ''}[${label}](${to})` : label)
    at = l.to
  }
  return out + text.slice(at)
}
