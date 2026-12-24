import { syntaxTree } from '@codemirror/language'
import type { EditorState, Extension, Range } from '@codemirror/state'
import { Facet, StateEffect, StateField } from '@codemirror/state'
import type { DecorationSet, ViewUpdate } from '@codemirror/view'
import { Decoration, EditorView, ViewPlugin, WidgetType } from '@codemirror/view'
import type { SyntaxNode, SyntaxNodeRef } from '@lezer/common'
import { parseWikiLinks } from '../../shared/links.ts'
import { isImage } from '../../shared/paths.ts'

export interface PreviewHost {
  resolve(target: string): string | null
  /** An object URL for a picture in the vault, or null. */
  image(path: string): Promise<string | null>
  openLink(target: string, heading: string): void
  openUrl(url: string): void
  openTag(tag: string): void
}

const noHost: PreviewHost = { resolve: () => null, image: async () => null, openLink() {}, openUrl() {}, openTag() {} }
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
function frontmatterEnd(s: EditorState): number {
  if (s.doc.line(1).text !== '---') return 0
  for (let i = 2; i <= Math.min(s.doc.lines, 200); i++) {
    const l = s.doc.line(i)
    if (l.text === '---') return l.to
  }
  return 0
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

function buildTables(s: EditorState): DecorationSet {
  const out: Range<Decoration>[] = []
  syntaxTree(s).iterate({
    enter(n) {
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

const tables = StateField.define<DecorationSet>({
  create: buildTables,
  update(v, tr) {
    const stale =
      tr.docChanged ||
      tr.selection ||
      tr.effects.some((e) => e.is(setFocus) || e.is(refreshPreview)) ||
      syntaxTree(tr.startState) !== syntaxTree(tr.state)
    return stale ? buildTables(tr.state) : v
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
    const widget = new Picture(src, path, alt, width)
    if (touches(s, from, to)) {
      out.push(mark('cm-source').range(from, to), Decoration.widget({ widget, side: 1 }).range(to))
    } else out.push(Decoration.replace({ widget }).range(from, to))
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
        if (l.embed && isImage(l.target)) {
          picture(from, to, l.target, path, '', Number(l.alias) || 0)
          return false
        }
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
      case 'Blockquote':
        eachLine(from, to, (l) => addLine(l.from, 'cm-quote'))
        return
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
      const refreshed = u.transactions.some((t) => t.effects.some((e) => e.is(refreshPreview) || e.is(setFocus)))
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
        if (e.button !== 0) return
        const el = (e.target as HTMLElement).closest<HTMLElement>('[data-target],[data-url],[data-tag]')
        if (el && !e.shiftKey) {
          const editing = el.matches('.cm-line *') && isBeingEdited(view, el)
          if (!editing || e.ctrlKey || e.metaKey) {
            e.preventDefault()
            const host = view.state.facet(previewHost)
            if (el.dataset.url) host.openUrl(el.dataset.url)
            else if (el.dataset.tag) host.openTag(el.dataset.tag)
            else host.openLink(el.dataset.target ?? '', el.dataset.heading ?? '')
            return true
          }
        }
        this.dragging = true
        return
      },
    },
  },
)

function isBeingEdited(view: EditorView, el: HTMLElement): boolean {
  const from = view.posAtDOM(el, 0)
  const to = view.posAtDOM(el, el.childNodes.length)
  return touches(view.state, from, to)
}

export const livePreview: Extension = [focused, tables, preview]
