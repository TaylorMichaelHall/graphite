import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import type { Extension } from '@codemirror/state'
import { EditorState } from '@codemirror/state'
import { EditorView, WidgetType } from '@codemirror/view'
import { findLanguage } from '../../shared/languages.ts'
import { cutPart, embedKey } from '../../shared/parts.ts'
import { titleOf } from '../../shared/paths.ts'
import { wantsTab } from '../ui.tsx'
import type { PreviewHost } from './preview.ts'
import { livePreview, previewHost, refreshPreview, trailOf } from './preview.ts'
import { codeColours, journalSyntax } from './syntax.ts'

/** Embedded notes on screen, which need telling when files change. */
const live = new Set<EditorView>()
export function refreshEmbeds() {
  for (const v of live) v.dispatch({ effects: refreshPreview.of(null) })
}

const inside = (host: PreviewHost): Extension => [
  EditorView.lineWrapping,
  EditorState.readOnly.of(true),
  EditorView.editable.of(false),
  EditorState.tabSize.of(4),
  EditorView.contentAttributes.of({ 'aria-label': 'Embedded note' }),
  markdown({ base: markdownLanguage, codeLanguages: findLanguage, extensions: journalSyntax, addKeymap: false }),
  codeColours,
  previewHost.of(host),
  livePreview,
]

interface Shown {
  key: string
  update(e: Embed): void
  destroy(): void
}
const shown = new WeakMap<HTMLElement, Shown>()

/** Another note, or part of one, shown in place of ![[it]]. It's drawn like the note itself, but can't be edited. */
export class Embed extends WidgetType {
  constructor(
    readonly path: string,
    readonly heading: string,
    readonly alias: string,
    /** Changes whenever the text does. */
    readonly version: string,
    readonly text: () => string | Promise<string>,
  ) {
    super()
  }
  override eq(o: Embed) {
    return o.path === this.path && o.heading === this.heading && o.alias === this.alias && o.version === this.version
  }
  toDOM(outer: EditorView) {
    const host = outer.state.facet(previewHost)
    const key = embedKey(this.path, this.heading)
    const { path, heading } = this
    const el = document.createElement('div')
    el.className = 'cm-embed'
    const title = document.createElement('button')
    title.type = 'button'
    title.tabIndex = -1
    title.className = 'cm-embed-title'
    title.title = 'Open this note'
    const go = (e: MouseEvent) => host.openLink(path, heading, wantsTab(e))
    title.onclick = go
    title.onauxclick = (e) => e.button === 1 && go(e)
    const box = document.createElement('div')
    el.append(title, box)

    let view: EditorView | null = null
    let asked = 0
    const say = (text: string) => {
      close()
      box.className = 'cm-embed-note'
      box.textContent = text
    }
    const close = () => {
      if (view) {
        live.delete(view)
        view.destroy()
      }
      view = null
    }
    const show = (text: string) => {
      const part = cutPart(text, heading)
      if (part === null) return say(`There’s no “${heading.replace(/^.*#/, '')}” in this note.`)
      if (!part) return say('This note is empty.')
      if (view) return view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: part } })
      box.className = ''
      box.textContent = ''
      view = new EditorView({
        parent: box,
        state: EditorState.create({
          doc: part,
          extensions: inside({
            ...host,
            path: () => path,
            trail: [...trailOf(host), key],
            openLink: (t, h, tab) => host.openLink(t || path, h, tab),
          }),
        }),
      })
      live.add(view)
    }
    const update = (e: Embed) => {
      title.textContent =
        e.alias || [titleOf(path), ...heading.split('#').filter(Boolean)].join(' › ').replace('› ^', '^')
      const mine = ++asked
      const text = e.text()
      if (typeof text === 'string') show(text)
      else
        void text.then(
          (t) => mine === asked && show(t),
          () => mine === asked && say('This note can’t be shown.'),
        )
    }
    update(this)

    // It grows as pictures and other notes inside it arrive.
    const size = new ResizeObserver(() => outer.requestMeasure())
    size.observe(el)
    // Clicking the text puts the cursor on the line with the link, as it isn't text of this note.
    el.addEventListener(
      'mousedown',
      (e) => {
        if ((e.target as Element).closest('button, [data-target], [data-url], [data-tag], [data-note], [data-ref]')) {
          if ((e.target as Element).closest('.cm-embed-title')) e.preventDefault()
          return
        }
        e.preventDefault()
        e.stopPropagation()
        if (e.button !== 0) return
        outer.dispatch({ selection: { anchor: outer.state.doc.lineAt(outer.posAtDOM(el)).to } })
        outer.focus()
      },
      true,
    )
    // The middle button would paste into the note around it.
    el.addEventListener('mouseup', (e) => e.button === 1 && e.preventDefault())
    shown.set(el, {
      key: `${key}|${this.alias}`,
      update,
      destroy() {
        asked++
        size.disconnect()
        close()
      },
    })
    return el
  }
  override updateDOM(el: HTMLElement) {
    const s = shown.get(el)
    if (s?.key !== `${embedKey(this.path, this.heading)}|${this.alias}`) return false
    s.update(this)
    return true
  }
  override destroy(el: HTMLElement) {
    shown.get(el)?.destroy()
    shown.delete(el)
  }
  override ignoreEvent() {
    return true
  }
}
