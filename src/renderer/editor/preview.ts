import { syntaxTree } from '@codemirror/language'
import type { EditorState, Extension, Range, Text } from '@codemirror/state'
import { Facet, StateEffect, StateField } from '@codemirror/state'
import type { DecorationSet, ViewUpdate } from '@codemirror/view'
import { Decoration, EditorView, ViewPlugin, WidgetType } from '@codemirror/view'
import type { SyntaxNode, SyntaxNodeRef } from '@lezer/common'
import type { Callout } from '../../shared/callouts.ts'
import { parseCallout } from '../../shared/callouts.ts'
import type { Footnotes } from '../../shared/footnotes.ts'
import { findFootnotes } from '../../shared/footnotes.ts'
import type { WikiLink } from '../../shared/links.ts'
import { parseWikiLinks } from '../../shared/links.ts'
import { cutPart, EMBED_DEPTH, EMBED_LINE, embedKey } from '../../shared/parts.ts'
import { isImage, isMarkdown } from '../../shared/paths.ts'
import { findTags } from '../../shared/tags.ts'
import type { Players } from '../media.ts'
import { CopyCode, copyOnHover } from './code.ts'
import { Embed } from './embed.ts'

export interface PreviewHost {
  /** The note being shown. */
  path(): string
  /** The notes this one is embedded in, and itself, so none of them is shown inside itself. */
  trail: string[]
  /** Another note's text, and something that changes when it does. */
  note(path: string): { version: string; text(): string | Promise<string> } | null
  resolve(target: string): string | null
  /** An object URL for a picture in the vault, or null. */
  image(path: string): Promise<string | null>
  /** Sound and video. */
  players: Pick<Players, 'version' | 'show'>
  openLink(target: string, heading: string, tab: boolean): void
  openUrl(url: string): void
  openTag(tag: string): void
}

/** What a note being shown is inside of, ending with itself. */
export const trailOf = (h: PreviewHost) => (h.trail.length ? h.trail : [embedKey(h.path(), '')])

const noHost: PreviewHost = {
  path: () => '',
  trail: [],
  note: () => null,
  resolve: () => null,
  image: async () => null,
  players: { version: () => null, show() {} },
  openLink() {},
  openUrl() {},
  openTag() {},
}
export const previewHost = Facet.define<PreviewHost, PreviewHost>({ combine: (v) => v[0] ?? noHost })

/** Redraws the preview, e.g. when files a link points to appear. */
export const refreshPreview = StateEffect.define<null>()

const setFocus = StateEffect.define<boolean>()
const focused = StateField.define<boolean>({
  create: () => false,
  update(v, tr) {
    for (const e of tr.effects) if (e.is(setFocus)) v = e.value
    return v
  },
  provide: () => EditorView.focusChangeEffect.of((_, f) => setFocus.of(f)),
})

const touches = (s: EditorState, from: number, to: number) =>
  s.field(focused) && s.selection.ranges.some((r) => r.from <= to && r.to >= from)

/** Length of a leading ---properties--- block, or 0. */
export function frontmatterEnd(s: EditorState): number {
  if (s.doc.line(1).text !== '---') return 0
  for (let i = 2; i <= Math.min(s.doc.lines, 200); i++) {
    const l = s.doc.line(i)
    if (l.text === '---') return l.to
  }
  return 0
}

// ---- callouts

/** A quote whose first line is [!type]. */
interface Box extends Callout {
  /** Where the [ is. */
  at: number
  /** The end of the first line. */
  head: number
  end: number
}

function boxAt(s: EditorState, quote: SyntaxNode): Box | null {
  const line = s.doc.lineAt(quote.from)
  const text = s.sliceDoc(quote.from, line.to)
  const skip = text.match(/^>[ \t]?/)?.[0].length ?? 0
  const c = parseCallout(text.slice(skip))
  return c && { ...c, at: quote.from + skip, head: line.to, end: s.doc.lineAt(quote.to).to }
}

const flip = StateEffect.define<number>({ map: (at, changes) => changes.mapPos(at, 1) })
/** Callouts opened or closed by hand, by position. Only for show: the note isn't changed. */
const flipped = StateField.define<number[]>({
  create: () => [],
  update(v, tr) {
    if (tr.docChanged && v.length) v = v.map((at) => tr.changes.mapPos(at, 1))
    for (const e of tr.effects)
      if (e.is(flip)) v = v.includes(e.value) ? v.filter((x) => x !== e.value) : [...v, e.value]
    return v
  },
})
const stays = (s: EditorState, b: Box) => !b.fold || (b.fold === '+') !== s.field(flipped).includes(b.at)
/** Closed callouts open while the cursor is inside. */
const isOpen = (s: EditorState, b: Box) => stays(s, b) || (b.end > b.head && touches(s, b.head + 1, b.end))

const ICONS: Record<Callout['icon'], string> = {
  pencil: 'M3 13l.6-2.9L10.8 3l2.2 2.2-7.1 7.2L3 13Z',
  lines: 'M3 4.5h10M3 8h10M3 11.5h6',
  info: 'M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12ZM8 7.5V11M8 5h.01',
  check: 'M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12ZM5.5 8.2 7.3 10l3.2-3.8',
  bulb: 'M6 11.5h4M6.5 14h3M6 11.5c0-1.6-2-2.2-2-4.7a4 4 0 0 1 8 0c0 2.500-2 3.100-2 4.700',
  question:
    'M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12ZM6.300 6.300a1.700 1.700 0 1 1 2.500 1.500c-.6.300-.8.600-.8 1.200M8 11h.01',
  warning: 'M8 2.500 14 13H2L8 2.500ZM8 6.500V9.500M8 11.300h.01',
  cross: 'M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12ZM6 6l4 4M10 6l-4 4',
  quote: 'M6.500 5C4.500 5.500 3.500 7 3.500 9v2h3V8.500h-1.500M12.500 5c-2 .5-3 2-3 4v2h3V8.500H11',
}
function svg(d: string): SVGElement {
  const el = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  el.setAttribute('viewBox', '0 0 16 16')
  el.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  path.setAttribute('d', d)
  el.append(path)
  return el
}

/** Stands in for [!type] at the top of a callout. */
class BoxHead extends WidgetType {
  constructor(
    readonly box: Box,
    readonly open: boolean,
  ) {
    super()
  }
  override eq(o: BoxHead) {
    const same = (['type', 'fold'] as const).every((k) => o.box[k] === this.box[k])
    return same && !o.box.title === !this.box.title && o.open === this.open
  }
  toDOM(view: EditorView) {
    const el = document.createElement('span')
    el.className = `cm-callout-head c-${this.box.color}`
    el.append(svg(ICONS[this.box.icon]))
    if (!this.box.title) el.append(this.box.name)
    if (!this.box.fold) return el
    const button = document.createElement('button')
    button.type = 'button'
    button.className = this.open ? 'open' : ''
    button.title = this.open ? 'Close' : 'Open'
    button.setAttribute('aria-label', button.title)
    button.setAttribute('aria-expanded', String(this.open))
    button.append(svg('M6 3l5 5-5 5'))
    button.onmousedown = (e) => e.preventDefault()
    button.onclick = () => {
      const s = view.state
      let n: SyntaxNode | null = syntaxTree(s).resolveInner(view.posAtDOM(el), 1)
      while (n && n.name !== 'Blockquote') n = n.parent
      const box = n && boxAt(s, n)
      if (!box) return
      // Closing it with the cursor inside would open it again, so that goes to the line after, or before.
      const inside = isOpen(s, box) && touches(s, box.head + 1, box.end)
      const out = box.end < s.doc.length ? box.end + 1 : Math.max(0, s.doc.lineAt(box.at).from - 1)
      view.dispatch({
        effects: inside && !stays(s, box) ? [] : flip.of(box.at),
        ...(inside ? { selection: { anchor: out } } : {}),
      })
    }
    el.append(button)
    return el
  }
  override ignoreEvent(e: Event) {
    return !!(e.target as HTMLElement).closest?.('button')
  }
}

// ---- footnotes

const footnoteCache = new WeakMap<Text, Footnotes>()
function footnotes(doc: Text): Footnotes {
  let f = footnoteCache.get(doc)
  if (!f) {
    f = findFootnotes(doc.toString())
    footnoteCache.set(doc, f)
  }
  return f
}

class Bullet extends WidgetType {
  eq() {
    return true
  }
  toDOM() {
    const el = document.createElement('span')
    el.className = 'cm-marker cm-bullet'
    return el
  }
}

class Checkbox extends WidgetType {
  constructor(readonly checked: boolean) {
    super()
  }
  override eq(o: Checkbox) {
    return o.checked === this.checked
  }
  toDOM(view: EditorView) {
    const wrap = document.createElement('span')
    wrap.className = 'cm-marker'
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.checked = this.checked
    box.setAttribute('aria-label', 'Done')
    box.disabled = view.state.readOnly
    box.onmousedown = (e) => e.preventDefault()
    box.onclick = () => {
      const line = view.state.doc.lineAt(view.posAtDOM(wrap))
      const m = line.text.match(/^(.*?\[)([ xX])\]/)
      if (!m) return
      const at = line.from + m[1]!.length
      view.dispatch({ changes: { from: at, to: at + 1, insert: m[2] === ' ' ? 'x' : ' ' }, userEvent: 'input.toggle' })
    }
    wrap.append(box)
    return wrap
  }
  override ignoreEvent() {
    return true
  }
}

class Rule extends WidgetType {
  override eq() {
    return true
  }
  toDOM() {
    const el = document.createElement('span')
    el.className = 'cm-rule'
    return el
  }
}

class Picture extends WidgetType {
  constructor(
    readonly src: string,
    readonly path: string | null,
    readonly alt: string,
    readonly width: number,
  ) {
    super()
  }
  override eq(o: Picture) {
    return o.src === this.src && o.path === this.path && o.alt === this.alt && o.width === this.width
  }
  toDOM(view: EditorView) {
    const el = document.createElement('span')
    el.className = 'cm-picture'
    const note = (text: string) => {
      el.classList.add('missing')
      el.textContent = text
    }
    if (/^https?:/i.test(this.src)) note(`Picture on the web, not loaded: ${this.src}`)
    else if (!this.path) note(`Picture not found: ${this.src}`)
    else {
      void view.state
        .facet(previewHost)
        .image(this.path)
        .then((url) => {
          if (!url) return note(`Picture can’t be shown: ${this.src}`)
          const img = document.createElement('img')
          img.alt = this.alt || this.src
          if (this.width) img.width = this.width
          img.onload = () => view.requestMeasure()
          img.onerror = () => note(`Picture can’t be shown: ${this.src}`)
          img.src = url
          el.replaceChildren(img)
        })
    }
    return el
  }
  override ignoreEvent() {
    return false
  }
}

class Player extends WidgetType {
  constructor(
    readonly path: string,
    readonly version: string,
    readonly width: number,
  ) {
    super()
  }
  override eq(o: Player) {
    return o.path === this.path && o.version === this.version && o.width === this.width
  }
  toDOM(view: EditorView) {
    const el = document.createElement('span')
    el.className = 'cm-player'
    view.state.facet(previewHost).players.show(el, this.path, this.width, () => view.requestMeasure())
    return el
  }
  // Clicks and keys are for its controls.
  override ignoreEvent() {
    return true
  }
}

/** Renders the inline formatting inside a table cell. */
function inline(text: string, host: PreviewHost): Node[] {
  const out: Node[] = []
  const re =
    /`([^`]+)`|\*\*(.+?)\*\*|__(.+?)__|\*(.+?)\*|~~(.+?)~~|==(.+?)==|\[\[([^[\]]+)\]\]|\[([^\]]+)\]\(([^)\s]+)\)/g
  let at = 0
  const el = (tag: string, inner: Node[] | string, cls = '') => {
    const n = document.createElement(tag)
    if (cls) n.className = cls
    n.append(...(typeof inner === 'string' ? [inner] : inner))
    return n
  }
  for (const m of text.matchAll(re)) {
    out.push(document.createTextNode(text.slice(at, m.index)))
    at = m.index + m[0].length
    const [, code, b1, b2, i, s, h, wiki, label, url] = m
    if (code) out.push(el('code', code))
    else if (b1 || b2) out.push(el('strong', inline((b1 ?? b2)!, host)))
    else if (i) out.push(el('em', inline(i, host)))
    else if (s) out.push(el('s', inline(s, host)))
    else if (h) out.push(el('mark', inline(h, host)))
    else if (wiki) {
      const l = parseWikiLinks(`[[${wiki.replace(/\\\|/, '|')}]]`)[0]
      const a = el('span', l ? l.alias || l.target || l.heading : wiki, 'cm-wikilink')
      if (l) Object.assign(a.dataset, { target: l.target, heading: l.heading })
      out.push(a)
    } else if (label) {
      const a = el('span', label, 'cm-link')
      a.dataset.url = url!
      out.push(a)
    }
  }
  out.push(document.createTextNode(text.slice(at)))
  return out
}

const splitRow = (row: string) =>
  row
    .trim()
    .replace(/^\|/, '')
    .replace(/(?<!\\)\|$/, '')
    .split(/(?<!\\)\|(?![^[]*\]\])/)
    .map((c) => c.trim().replace(/\\\|/g, '|'))

class Table extends WidgetType {
  constructor(readonly src: string) {
    super()
  }
  override eq(o: Table) {
    return o.src === this.src
  }
  toDOM(view: EditorView) {
    const host = view.state.facet(previewHost)
    const lines = this.src.split('\n')
    const align = splitRow(lines[1] ?? '').map((c) => (/^:-+:$/.test(c) ? 'center' : /-:$/.test(c) ? 'right' : ''))
    const wrap = document.createElement('div')
    wrap.className = 'cm-table'
    const table = document.createElement('table')
    lines.forEach((line, n) => {
      if (n === 1) return
      const tr = document.createElement('tr')
      const cells = splitRow(line)
      for (let i = 0; i < Math.max(align.length, 1); i++) {
        const td = document.createElement(n === 0 ? 'th' : 'td')
        if (align[i]) td.style.textAlign = align[i]!
        td.append(...inline(cells[i] ?? '', host))
        tr.append(td)
      }
      tr.onmousedown = (e) => {
        if (e.button !== 0 || (e.target as HTMLElement).closest('[data-target],[data-url]')) return
        e.preventDefault()
        const start = view.state.doc.lineAt(view.posAtDOM(wrap)).number
        view.dispatch({ selection: { anchor: view.state.doc.line(Math.min(start + n, view.state.doc.lines)).to } })
        view.focus()
      }
      table.append(tr)
    })
    wrap.append(table)
    return wrap
  }
  override ignoreEvent(e: Event) {
    return !(e.target as HTMLElement).closest?.('[data-target],[data-url]')
  }
}

/** What takes the place of whole lines: tables, and the insides of closed callouts. */
function buildBlocks(s: EditorState): DecorationSet {
  const out: Range<Decoration>[] = []
  syntaxTree(s).iterate({
    enter(n) {
      if (n.name === 'Blockquote') {
        const box = boxAt(s, n.node)
        if (!box || box.end <= box.head || isOpen(s, box)) return
        out.push(Decoration.replace({}).range(box.head, box.end))
        return false
      }
      if (n.name !== 'Table') return !/^(Paragraph|FencedCode|ATXHeading\d|HTMLBlock)$/.test(n.name)
      const from = s.doc.lineAt(n.from)
      const to = s.doc.lineAt(n.to)
      if (from.from === n.from && !touches(s, from.from, to.to))
        out.push(
          Decoration.replace({ widget: new Table(s.sliceDoc(from.from, to.to)), block: true }).range(from.from, to.to),
        )
      return false
    },
  })
  return Decoration.set(out)
}

const blocks = StateField.define<DecorationSet>({
  create: buildBlocks,
  update(v, tr) {
    const stale =
      tr.docChanged ||
      tr.selection ||
      tr.effects.some((e) => e.is(setFocus) || e.is(refreshPreview) || e.is(flip)) ||
      syntaxTree(tr.startState) !== syntaxTree(tr.state)
    return stale ? buildBlocks(tr.state) : v
  },
  provide: (f) => EditorView.decorations.from(f),
})

const hide = Decoration.replace({})
const mark = (cls: string, attributes?: Record<string, string>) => Decoration.mark({ class: cls, attributes })
const INLINE: Record<string, [cls: string, mark: string]> = {
  StrongEmphasis: ['cm-strong', 'EmphasisMark'],
  Emphasis: ['cm-em', 'EmphasisMark'],
  Strikethrough: ['cm-strike', 'StrikethroughMark'],
  Highlight: ['cm-highlight', 'HighlightMark'],
  InlineCode: ['cm-code', 'CodeMark'],
}

function build(view: EditorView): DecorationSet {
  const s = view.state
  const host = s.facet(previewHost)
  const out: Range<Decoration>[] = []
  const lineClasses = new Map<number, string[]>()
  const addLine = (pos: number, ...cls: string[]) => lineClasses.set(pos, [...(lineClasses.get(pos) ?? []), ...cls])
  const fm = frontmatterEnd(s)

  if (fm) {
    const last = s.doc.lineAt(fm).number
    for (let i = 1; i <= last; i++)
      addLine(s.doc.line(i).from, 'cm-props', ...(i === 1 ? ['first'] : i === last ? ['last'] : []))
    for (const t of findTags(s.sliceDoc(0, fm)))
      out.push(mark('cm-tag', { 'data-tag': `#${t.name}` }).range(t.from, t.to))
  }

  const eachLine = (
    from: number,
    to: number,
    fn: (line: { from: number; to: number; text: string }, i: number, last: boolean) => void,
  ) => {
    const a = s.doc.lineAt(from).number
    const b = s.doc.lineAt(to).number
    for (let i = a; i <= b; i++) fn(s.doc.line(i), i - a, i === b)
  }

  const hideMarks = (n: SyntaxNode, name: string) => {
    for (const m of n.getChildren(name)) if (m.from < m.to) out.push(hide.range(m.from, m.to))
  }

  const picture = (from: number, to: number, src: string, path: string | null, alt: string, width: number) => {
    const playing = path && host.players.version(path)
    const widget = playing ? new Player(path, playing, width) : new Picture(src, path, alt, width)
    if (touches(s, from, to)) {
      out.push(mark('cm-source').range(from, to), Decoration.widget({ widget, side: 1 }).range(to))
    } else out.push(Decoration.replace({ widget }).range(from, to))
  }

  /** Shows a note in place of ![[it]], if that has a line to itself. Otherwise it's just a link. */
  const embed = (from: number, to: number, l: WikiLink, found: string | null): boolean => {
    const line = s.doc.lineAt(from)
    const here = host.path()
    const path = l.target ? found : here
    if (!path || !isMarkdown(path) || !EMBED_LINE.test(line.text)) return false
    const trail = trailOf(host)
    if (trail.length > EMBED_DEPTH || trail.includes(embedKey(path, l.heading))) return false
    let source = host.note(path)
    if (path === here && !s.readOnly) {
      const text = s.doc.toString()
      source = { version: cutPart(text, l.heading) ?? '', text: () => text }
    }
    if (!source) return false
    const widget = new Embed(path, l.heading, l.alias, source.version, source.text)
    if (touches(s, line.from, line.to)) {
      out.push(mark('cm-source').range(from, to), Decoration.widget({ widget, side: 1 }).range(to))
    } else out.push(Decoration.replace({ widget }).range(from, to))
    return true
  }

  const enter = (ref: SyntaxNodeRef): boolean | void => {
    const { name, from, to } = ref
    if (to <= fm && name !== 'Document') return false
    if (from < fm && name !== 'Document') return
    const active = touches(s, from, to)

    const heading = name.match(/^(?:ATX|Setext)Heading(\d)$/)
    if (heading) {
      eachLine(from, to, (l) => addLine(l.from, 'cm-h', `cm-h${heading[1]}`))
      const line = s.doc.lineAt(from)
      for (const m of ref.node.getChildren('HeaderMark')) {
        if (touches(s, line.from, s.doc.lineAt(to).to)) out.push(mark('cm-syntax').range(m.from, m.to))
        else if (m.from === from) out.push(hide.range(m.from, Math.min(m.to + 1, line.to)))
        else out.push(hide.range(m.from, m.to))
      }
      return
    }

    const simple = INLINE[name]
    if (simple) {
      out.push(mark(simple[0]).range(from, to))
      if (!active) hideMarks(ref.node, simple[1])
      else for (const m of ref.node.getChildren(simple[1])) out.push(mark('cm-syntax').range(m.from, m.to))
      return
    }

    switch (name) {
      case 'WikiLink': {
        const l = parseWikiLinks(s.sliceDoc(from, to), from)[0]
        if (!l) return false
        const path = l.target ? host.resolve(l.target) : ''
        if (l.embed && (isImage(l.target) || (path && host.players.version(path)))) {
          picture(from, to, l.target, path, '', Number(l.alias) || 0)
          return false
        }
        if (l.embed && embed(from, to, l, path)) return false
        out.push(
          mark(`cm-wikilink${path === null ? ' unresolved' : ''}`, {
            'data-target': l.target,
            'data-heading': l.heading,
          }).range(from, to),
        )
        if (!active) {
          const open = l.embed ? 3 : 2
          const pipe = s.sliceDoc(from, to).indexOf('|')
          out.push(hide.range(from, l.alias ? from + pipe + 1 : from + open), hide.range(to - 2, to))
        }
        return false
      }
      case 'Image': {
        const m = s.sliceDoc(from, to).match(/^!\[([^\]]*)\]\(<?([^>)\s]+(?: [^>)"]+)*)>?/)
        if (!m) return
        let src = m[2]!
        try {
          src = decodeURIComponent(src)
        } catch {
          /* not encoded */
        }
        const size = m[1]!.match(/^(.*?)\|?(\d+)$/)
        picture(
          from,
          to,
          src,
          /^https?:/i.test(src) ? null : host.resolve(src.replace(/^\.\//, '')),
          size ? size[1]! : m[1]!,
          size ? +size[2]! : 0,
        )
        return false
      }
      case 'Link': {
        const url = ref.node.getChild('URL')
        const marks = ref.node.getChildren('LinkMark')
        if (!url || marks.length < 3) return
        out.push(mark('cm-link', { 'data-url': s.sliceDoc(url.from, url.to) }).range(from, to))
        if (!active) out.push(hide.range(marks[0]!.from, marks[0]!.to), hide.range(marks[1]!.from, to))
        return
      }
      case 'URL':
        if (ref.node.parent?.name !== 'Link' && ref.node.parent?.name !== 'Image') {
          const url = s.sliceDoc(from, to)
          out.push(
            mark('cm-link', {
              'data-url': /^www\./i.test(url) ? `https://${url}` : /^[^:/]+@/.test(url) ? `mailto:${url}` : url,
            }).range(from, to),
          )
        }
        return
      case 'Tag':
        out.push(mark('cm-tag', { 'data-tag': s.sliceDoc(from, to) }).range(from, to))
        return
      case 'HorizontalRule':
        if (active) out.push(mark('cm-syntax').range(from, to))
        else out.push(Decoration.replace({ widget: new Rule() }).range(from, to))
        return
      case 'Escape':
        if (!active) out.push(hide.range(from, from + 1))
        return
      case 'Blockquote': {
        const box = boxAt(s, ref.node)
        if (!box) {
          eachLine(from, to, (l) => addLine(l.from, 'cm-quote'))
          return
        }
        const open = isOpen(s, box)
        // One inside another keeps the outer box, with a heading of its own.
        let inner = false
        for (let p = ref.node.parent; p; p = p.parent) if (p.name === 'Blockquote' && boxAt(s, p)) inner = true
        if (!inner)
          eachLine(from, to, (l, i, last) =>
            addLine(
              l.from,
              'cm-callout',
              `c-${box.color}`,
              ...(i === 0 ? ['first'] : []),
              ...(last || (i === 0 && !open) ? ['last'] : []),
            ),
          )
        const title = Math.min(box.at + box.length, box.head)
        if (touches(s, s.doc.lineAt(from).from, box.head)) out.push(mark('cm-syntax').range(box.at, title))
        else out.push(Decoration.replace({ widget: new BoxHead(box, open) }).range(box.at, title))
        if (title < box.head) out.push(mark(`cm-callout-title c-${box.color}`).range(title, box.head))
        return
      }
      case 'FootnoteRef': {
        const label = s.sliceDoc(from + 2, to - 1)
        const note = footnotes(s.doc).notes.get(label.toLowerCase())
        out.push(
          mark(`cm-footnote-ref${note ? '' : ' unresolved'}`, {
            'data-note': label,
            title: note ? note.text : 'This footnote hasn’t been written',
          }).range(from, to),
        )
        if (!active) out.push(hide.range(from, from + 2), hide.range(to - 1, to))
        return false
      }
      case 'InlineFootnote':
        out.push(mark('cm-footnote-inline').range(from, to))
        if (!active) hideMarks(ref.node, 'FootnoteMark')
        return
      case 'Footnote': {
        const line = s.doc.lineAt(from)
        addLine(line.from, 'cm-footnote')
        const label = ref.node.getChild('FootnoteMark')!
        out.push(
          mark('cm-footnote-ref', { 'data-ref': s.sliceDoc(from + 2, label.to - 2), title: 'Back to the text' }).range(
            label.from,
            label.to,
          ),
        )
        if (!touches(s, line.from, line.to)) out.push(hide.range(from, from + 2), hide.range(label.to - 2, label.to))
        return
      }
      case 'QuoteMark': {
        const line = s.doc.lineAt(from)
        if (touches(s, line.from, line.to)) out.push(mark('cm-syntax').range(from, to))
        else out.push(hide.range(from, s.sliceDoc(to, to + 1) === ' ' ? to + 1 : to))
        return
      }
      case 'ListItem': {
        const list = ref.node.getChild('ListMark')
        if (!list) return
        let depth = 0
        for (let p = ref.node.parent; p; p = p.parent) if (p.name === 'ListItem') depth++
        const line = s.doc.lineAt(list.from)
        // "- - x": only the first marker on a line gets the hanging indent.
        if (!/^[\s>]*$/.test(s.sliceDoc(line.from, list.from))) return
        const end = Math.min(list.to + 1, line.to)
        out.push(Decoration.line({ class: 'cm-li', attributes: { style: `--depth:${depth}` } }).range(line.from))
        const indent = s.sliceDoc(line.from, list.from).match(/[ \t]*$/)![0].length
        if (indent) out.push(hide.range(list.from - indent, list.from))
        const task = ref.node.getChild('Task')?.getChild('TaskMarker')
        if (task) {
          const checked = /x/i.test(s.sliceDoc(task.from, task.to))
          if (checked && task.to + 1 < line.to) out.push(mark('cm-done').range(task.to + 1, line.to))
          const stop = Math.min(task.to + 1, line.to)
          if (!touches(s, list.from, stop - 1))
            out.push(Decoration.replace({ widget: new Checkbox(checked) }).range(list.from, stop))
          else out.push(mark('cm-marker raw').range(list.from, stop))
        } else if (/^[-*+]/.test(s.sliceDoc(list.from, list.to)) && !touches(s, list.from, list.to))
          out.push(Decoration.replace({ widget: new Bullet() }).range(list.from, end))
        else out.push(mark('cm-marker raw').range(list.from, end))
        return
      }
      case 'FencedCode': {
        const info = ref.node.getChild('CodeInfo')
        const marks = ref.node.getChildren('CodeMark')
        eachLine(from, to, (l, i, last) =>
          addLine(l.from, 'cm-block', ...(i === 0 ? ['first'] : []), ...(last ? ['last'] : [])),
        )
        out.push(Decoration.widget({ widget: new CopyCode(), side: 1 }).range(s.doc.lineAt(from).to))
        for (const m of marks) {
          const line = s.doc.lineAt(m.from)
          if (active) out.push(mark('cm-syntax').range(m.from, line.to))
          else if (m === marks[0] && info) {
            out.push(hide.range(m.from, info.from), mark('cm-lang').range(info.from, info.to))
          } else out.push(hide.range(m.from, m.to))
        }
        return
      }
      case 'CodeBlock':
        eachLine(from, to, (l) => addLine(l.from, 'cm-block'))
        return
      case 'HTMLBlock':
      case 'HTMLTag':
      case 'Comment':
      case 'CommentBlock':
        out.push(mark('cm-syntax').range(from, to))
        return
      case 'Table':
        eachLine(from, to, (l) => addLine(l.from, 'cm-tablesrc'))
        return
    }
  }

  // Overlapping viewport ranges would add a node's decorations twice.
  const seen = new Set<string>()
  for (const { from, to } of view.visibleRanges) {
    syntaxTree(s).iterate({
      from,
      to,
      enter(n) {
        const key = `${n.name}${n.from},${n.to}`
        if (seen.has(key)) return
        seen.add(key)
        return enter(n)
      },
    })
  }
  for (const [pos, cls] of lineClasses) out.push(Decoration.line({ class: [...new Set(cls)].join(' ') }).range(pos))
  // A plugin may not hide a line break, e.g. in a link split over two lines.
  const ok = (r: Range<Decoration>) =>
    r.from === r.to || !(r.value as unknown as { point: boolean }).point || s.doc.lineAt(r.from).to >= r.to
  return Decoration.set(out.filter(ok), true)
}

const preview = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    /** While the mouse is down the layout holds still, so text doesn't shift under a drag. */
    dragging = false
    release = () => {
      if (!this.dragging) return
      this.dragging = false
      this.view.dispatch({ effects: refreshPreview.of(null) })
    }
    constructor(readonly view: EditorView) {
      this.decorations = build(view)
      window.addEventListener('mouseup', this.release)
    }
    update(u: ViewUpdate) {
      const refreshed = u.transactions.some((t) =>
        t.effects.some((e) => e.is(refreshPreview) || e.is(setFocus) || e.is(flip)),
      )
      if (
        u.docChanged ||
        u.viewportChanged ||
        syntaxTree(u.startState) !== syntaxTree(u.state) ||
        refreshed ||
        (u.selectionSet && !this.dragging)
      )
        this.decorations = this.dragging && !u.docChanged && !u.viewportChanged ? this.decorations : build(u.view)
    }
    destroy() {
      window.removeEventListener('mouseup', this.release)
    }
  },
  {
    decorations: (p) => p.decorations,
    eventHandlers: {
      mousedown(e, view) {
        // The middle button acts once it's let go, or it would also paste into what opens.
        if (e.button === 1 && linkAt(e)) e.preventDefault()
        if (e.button !== 0) return
        const el = linkAt(e)
        if (el && !e.shiftKey) {
          const editing = el.matches('.cm-line *') && isBeingEdited(view, el)
          if (!editing || e.ctrlKey || e.metaKey) {
            e.preventDefault()
            if (el.dataset.note || el.dataset.ref) {
              const f = footnotes(view.state.doc)
              const { note, ref } = el.dataset
              const to = note ? f.notes.get(note.toLowerCase())?.from : f.refs.get(ref!.toLowerCase())
              if (to !== undefined) {
                // Past the label, so the note itself is what's being edited.
                const line = view.state.doc.lineAt(to)
                const end = note ? line.to : to + ref!.length + 3
                view.dispatch({ selection: { anchor: end }, effects: EditorView.scrollIntoView(end, { y: 'center' }) })
                view.focus()
              }
            } else follow(view, el, e.ctrlKey || e.metaKey)
            return true
          }
        }
        this.dragging = true
        return
      },
      mouseup(e, view) {
        const el = e.button === 1 && linkAt(e)
        if (!el || el.dataset.note || el.dataset.ref) return
        e.preventDefault()
        setTimeout(() => follow(view, el, true))
        return true
      },
    },
  },
)

const linkAt = (e: MouseEvent) =>
  (e.target as HTMLElement).closest<HTMLElement>('[data-target],[data-url],[data-tag],[data-note],[data-ref]')

function follow(view: EditorView, el: HTMLElement, tab: boolean) {
  const host = view.state.facet(previewHost)
  if (el.dataset.url) host.openUrl(el.dataset.url)
  else if (el.dataset.tag) host.openTag(el.dataset.tag)
  else host.openLink(el.dataset.target ?? '', el.dataset.heading ?? '', tab)
}

function isBeingEdited(view: EditorView, el: HTMLElement): boolean {
  const from = view.posAtDOM(el, 0)
  const to = view.posAtDOM(el, el.childNodes.length)
  return touches(view.state, from, to)
}

export const livePreview: Extension = [focused, flipped, blocks, preview, copyOnHover]
