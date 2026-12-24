import {
  codeFolding,
  ensureSyntaxTree,
  foldEffect,
  foldedRanges,
  syntaxTree,
  syntaxTreeAvailable,
  unfoldEffect,
} from '@codemirror/language'
import type { EditorState, Extension, Range } from '@codemirror/state'
import { Prec, StateEffect } from '@codemirror/state'
import type { Command, DecorationSet, ViewUpdate } from '@codemirror/view'
import { Decoration, type EditorView, keymap, ViewPlugin, WidgetType } from '@codemirror/view'
import type { SyntaxNode, Tree } from '@lezer/common'
import { parseWikiLinks } from '../../shared/links.ts'
import { frontmatterEnd } from './preview.ts'

/** A heading or list item, and what's under it. */
export interface Section {
  /** Where its first line starts. */
  at: number
  /** What folds away: from the end of its own line to the end of what's under it. The same if there's nothing. */
  from: number
  to: number
  /** 1 to 6 for headings, 0 for list items. */
  level: number
  title: string
}

/** A heading's text as it reads, without the markdown. */
function plain(s: EditorState, heading: SyntaxNode): string {
  let out = ''
  let at = heading.from
  const swap = (from: number, to: number, text = '') => {
    out += s.sliceDoc(at, from) + text
    at = to
  }
  heading.cursor().iterate((n) => {
    if (n.name === 'WikiLink') {
      const l = parseWikiLinks(s.sliceDoc(n.from, n.to), 0)[0]
      swap(n.from, n.to, l && (l.alias || [l.target, l.heading].filter(Boolean).join(' › ')))
      return false
    }
    const parent = n.node.parent?.name
    const drop =
      /Mark$|^(FootnoteRef|InlineFootnote|Comment|HTMLTag|LinkTitle)$/.test(n.name) ||
      (n.name === 'URL' && (parent === 'Link' || parent === 'Image'))
    if (drop) swap(n.from, n.to)
    else if (n.name === 'Escape') swap(n.from, n.from + 1)
    return !drop
  })
  return (out + s.sliceDoc(at, heading.to)).replace(/\s+/g, ' ').trim()
}

const cache = new WeakMap<Tree, Section[]>()

/** Long enough to read any real note to its end, for when half an answer would be wrong. */
const PATIENT = 3000
/** Sent when more of a huge note has been read. */
export const readOn = StateEffect.define<null>()

/**
 * Every heading and list item, in order. Ones inside quotes are left out. A huge note may not be read to its end in
 * the time given, in milliseconds. Asking again carries on from there.
 */
export function sections(s: EditorState, time = 40): Section[] {
  const tree = ensureSyntaxTree(s, s.doc.length, time) ?? syntaxTree(s)
  const known = cache.get(tree)
  if (known) return known
  const out: Section[] = []
  /** Blank lines at the end stay, to keep what follows apart. */
  const trimmed = (from: number, to: number) => {
    let line = s.doc.lineAt(to)
    while (line.from > from && !line.text.trim()) line = s.doc.line(line.number - 1)
    return Math.max(from, line.to)
  }
  const list = (node: SyntaxNode) => {
    for (const item of node.getChildren('ListItem')) {
      const line = s.doc.lineAt(item.from)
      // "- - x" is two items on one line, which fold as one.
      if (out.at(-1)?.at !== line.from)
        out.push({ at: line.from, from: line.to, to: trimmed(line.to, item.to), level: 0, title: '' })
      for (let n = item.firstChild; n; n = n.nextSibling) if (/List$/.test(n.name)) list(n)
    }
  }
  const open: Section[] = []
  const close = (level: number, end: number) => {
    while (open.length && open.at(-1)!.level >= level) {
      const h = open.pop()!
      h.to = trimmed(h.from, Math.max(h.from, end))
    }
  }
  const props = frontmatterEnd(s)
  for (let n = tree.topNode.firstChild; n; n = n.nextSibling) {
    if (n.from < props) continue
    const level = Number(n.name.match(/^(?:ATX|Setext)Heading(\d)$/)?.[1])
    if (level) {
      const { from: at } = s.doc.lineAt(n.from)
      const { to: from } = s.doc.lineAt(n.to)
      close(level, at - 1)
      const h = { at, from, to: from, level, title: plain(s, n) }
      out.push(h)
      open.push(h)
    } else if (/List$/.test(n.name)) list(n)
  }
  close(0, s.doc.length)
  cache.set(tree, out)
  return out
}

export const headings = (s: EditorState) => sections(s).filter((x) => x.level > 0)

function folds(s: EditorState): Map<number, { from: number; to: number }> {
  const out = new Map<number, { from: number; to: number }>()
  foldedRanges(s).between(0, s.doc.length, (from, to) => void out.set(from, { from, to }))
  return out
}

function fold(view: EditorView, list: Section[]) {
  const done = folds(view.state)
  const fresh = list.filter((x) => x.to > x.from && !done.has(x.from))
  if (!fresh.length) return
  // The cursor can't stay inside, or it would open again.
  const { head } = view.state.selection.main
  const around = fresh.find((x) => x.from < head && head <= x.to)
  view.dispatch({
    effects: fresh.map((x) => foldEffect.of(x)),
    ...(around ? { selection: { anchor: around.from } } : {}),
  })
}
const unfold = (view: EditorView, list: Iterable<{ from: number; to: number }>) => {
  const effects = [...list].map((x) => unfoldEffect.of(x))
  if (effects.length) view.dispatch({ effects })
}

export const foldAll: Command = (view) => {
  fold(view, sections(view.state, PATIENT))
  return true
}
export const unfoldAll: Command = (view) => {
  unfold(view, folds(view.state).values())
  return true
}

/** Folds the section the cursor is in, then the one around that. */
const foldHere: Command = (view) => {
  const { head } = view.state.selection.main
  const done = folds(view.state)
  const x = sections(view.state, PATIENT).findLast(
    (x) => x.at <= head && head <= x.to && x.to > x.from && !done.has(x.from),
  )
  if (x) fold(view, [x])
  return true
}
const unfoldHere: Command = (view) => {
  const line = view.state.doc.lineAt(view.state.selection.main.head)
  unfold(
    view,
    [...folds(view.state).values()].filter((x) => (x.from >= line.from && x.from <= line.to) || x.to === line.to),
  )
  return true
}
/** Enter at the end of a folded heading writes under it, so what's there has to show. */
const openFirst: Command = (view) => {
  const { main } = view.state.selection
  const x = main.empty && folds(view.state).get(main.head)
  if (x) unfold(view, [x])
  return false
}

// ---- remembering what's folded

/** Sections are remembered by a number made from their first line, so the text isn't kept anywhere else. */
function keys(s: EditorState): Map<number, Section> {
  const out = new Map<number, Section>()
  for (const x of sections(s, PATIENT)) {
    let h = 0x811c9dc5
    const line = s.doc.lineAt(x.at).text
    for (let i = 0; i < line.length; i++) h = Math.imul(h ^ line.charCodeAt(i), 0x01000193)
    h >>>= 0
    // The same line again gets the next free number.
    while (out.has(h)) h = (h + 1) >>> 0
    out.set(h, x)
  }
  return out
}
export function foldKeys(s: EditorState): number[] {
  const done = folds(s)
  return done.size ? [...keys(s)].filter(([, x]) => done.has(x.from)).map(([k]) => k) : []
}
/** Folds what was folded before, except around the cursor. */
export function restoreFolds(view: EditorView, saved: number[]) {
  if (!saved.length) return
  const { head } = view.state.selection.main
  const known = keys(view.state)
  const effects: StateEffect<unknown>[] = []
  for (const k of saved) {
    const x = known.get(k)
    if (x && x.to > x.from && !(x.from < head && head <= x.to)) effects.push(foldEffect.of(x))
  }
  view.dispatch({ effects })
}

// ---- arrows

class Arrow extends WidgetType {
  constructor(readonly open: boolean) {
    super()
  }
  override eq(o: Arrow) {
    return o.open === this.open
  }
  toDOM(view: EditorView) {
    const el = document.createElement('span')
    el.className = `cm-fold${this.open ? '' : ' closed'}`
    const button = document.createElement('button')
    button.type = 'button'
    button.tabIndex = -1
    button.title = this.open ? 'Fold' : 'Unfold'
    button.setAttribute('aria-label', button.title)
    button.setAttribute('aria-expanded', String(this.open))
    button.onmousedown = (e) => e.preventDefault()
    button.onclick = () => {
      const { from: at } = view.state.doc.lineAt(view.posAtDOM(el))
      const x = sections(view.state, PATIENT).find((x) => x.at === at)
      const done = x && folds(view.state).get(x.from)
      if (done) unfold(view, [done])
      else if (x) fold(view, [x])
    }
    // Nothing wide, but it gives the line something to hang the button on.
    el.append('\u200b', button)
    return el
  }
  override ignoreEvent() {
    return true
  }
}
const OPEN = Decoration.widget({ widget: new Arrow(true), side: -1 })
const CLOSED = Decoration.widget({ widget: new Arrow(false), side: -1 })

function arrows(view: EditorView): DecorationSet {
  const done = folds(view.state)
  const out: Range<Decoration>[] = []
  const { from, to } = view.viewport
  for (const x of sections(view.state)) {
    if (x.at > to) break
    if (x.at < from) continue
    if (done.has(x.from)) out.push(CLOSED.range(x.at))
    else if (x.to > x.from) out.push(OPEN.range(x.at))
  }
  return Decoration.set(out)
}

const arrowPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    timer: ReturnType<typeof setTimeout> | undefined
    constructor(readonly view: EditorView) {
      this.decorations = arrows(view)
      this.finish()
    }
    /** Reads the rest of a huge note a bit at a time. */
    finish() {
      clearTimeout(this.timer)
      if (!syntaxTreeAvailable(this.view.state))
        this.timer = setTimeout(() => this.view.dispatch({ effects: readOn.of(null) }), 60)
    }
    destroy() {
      clearTimeout(this.timer)
    }
    update(u: ViewUpdate) {
      if (
        u.docChanged ||
        u.viewportChanged ||
        foldedRanges(u.startState) !== foldedRanges(u.state) ||
        syntaxTree(u.startState) !== syntaxTree(u.state) ||
        u.transactions.some((t) => t.effects.some((e) => e.is(readOn)))
      ) {
        this.decorations = arrows(u.view)
        this.finish()
      }
    }
  },
  { decorations: (p) => p.decorations },
)

export const folding: Extension = [
  codeFolding({
    placeholderDOM(_view, onclick) {
      const el = document.createElement('button')
      el.type = 'button'
      el.tabIndex = -1
      el.className = 'cm-folded'
      el.textContent = '…'
      el.title = 'Unfold'
      el.setAttribute('aria-label', 'Unfold')
      el.onclick = onclick
      return el
    },
  }),
  arrowPlugin,
  Prec.highest(keymap.of([{ key: 'Enter', run: openFirst }])),
  keymap.of([
    { key: 'Ctrl-Shift-[', mac: 'Cmd-Alt-[', run: foldHere },
    { key: 'Ctrl-Shift-]', mac: 'Cmd-Alt-]', run: unfoldHere },
    { key: 'Ctrl-Alt-[', run: foldAll },
    { key: 'Ctrl-Alt-]', run: unfoldAll },
  ]),
]
