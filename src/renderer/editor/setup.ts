import type { CompletionContext, CompletionResult } from '@codemirror/autocomplete'
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap, indentLess, indentMore } from '@codemirror/commands'
import { markdown, markdownKeymap, markdownLanguage } from '@codemirror/lang-markdown'
import { indentUnit } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search'
import type { Extension, StateCommand } from '@codemirror/state'
import { EditorSelection, EditorState, Prec } from '@codemirror/state'
import { drawSelection, dropCursor, EditorView, keymap, placeholder } from '@codemirror/view'
import { basename, dirname, isHidden } from '../../shared/paths.ts'
import { api } from '../api.ts'
import { files } from '../files.ts'
import type { PreviewHost } from './preview.ts'
import { livePreview, previewHost } from './preview.ts'
import { codeColours, journalSyntax } from './syntax.ts'

/** Wraps the selection in `m`, or unwraps it if it's already wrapped. */
const toggle =
  (m: string): StateCommand =>
  ({ state, dispatch }) => {
    const n = m.length
    dispatch(
      state.update(
        state.changeByRange((r) => {
          const w = r.empty ? state.wordAt(r.head) : null
          const { from, to } = w ?? r
          const isMark = (a: number) => state.sliceDoc(a, a + n) === m
          if (from >= n && isMark(from - n) && isMark(to))
            return {
              changes: [
                { from: from - n, to: from },
                { from: to, to: to + n },
              ],
              range: EditorSelection.range(r.anchor - n, r.head - n),
            }
          if (to - from >= 2 * n && isMark(from) && isMark(to - n))
            return {
              changes: [
                { from, to: from + n },
                { from: to - n, to },
              ],
              range: EditorSelection.range(from, to - 2 * n),
            }
          return {
            changes: [
              { from, insert: m },
              { from: to, insert: m },
            ],
            range: EditorSelection.range(r.anchor + n, r.head + n),
          }
        }),
        { userEvent: 'input', scrollIntoView: true },
      ),
    )
    return true
  }

const link: StateCommand = ({ state, dispatch }) => {
  const r = state.selection.main
  const text = state.sliceDoc(r.from, r.to)
  dispatch(
    state.update({
      changes: { from: r.from, to: r.to, insert: `[${text}]()` },
      selection: { anchor: text ? r.from + text.length + 3 : r.from + 1 },
      userEvent: 'input',
    }),
  )
  return true
}

const toggleTask: StateCommand = ({ state, dispatch }) => {
  const line = state.doc.lineAt(state.selection.main.head)
  const m = line.text.match(/^(\s*)([-*+] )?(\[([ xX])\] )?/)!
  const at = line.from + m[1]!.length
  const insert = m[3] ? (m[4] === ' ' ? '- [x] ' : '- ') : '- [ ] '
  const to = at + (m[2]?.length ?? 0) + (m[3]?.length ?? 0)
  dispatch(state.update({ changes: { from: at, to, insert }, userEvent: 'input' }))
  return true
}

const inList = (s: EditorState) =>
  s.selection.ranges.every((r) => /^\s*([-*+]|\d+[.)])\s/.test(s.doc.lineAt(r.head).text))

const tab: StateCommand = (t) => {
  if (inList(t.state) || !t.state.selection.main.empty) return indentMore(t)
  t.dispatch(t.state.update(t.state.replaceSelection('\t'), { userEvent: 'input', scrollIntoView: true }))
  return true
}

function linkCompletions(cx: CompletionContext): CompletionResult | null {
  const m = cx.matchBefore(/\[\[[^[\]\n|#]*$/)
  if (!m) return null
  const { list, resolver } = files.current
  return {
    from: m.from + 2,
    validFor: /^[^[\]\n|#]*$/,
    options: list
      .filter((f) => !isHidden(f.path))
      .map((f) => ({
        label: resolver.linkText(f.path),
        detail: dirname(f.path) || undefined,
        apply(view: EditorView, _c: unknown, from: number, to: number) {
          const insert = resolver.linkText(f.path)
          const closed = view.state.sliceDoc(to, to + 2) === ']]'
          view.dispatch({
            changes: { from, to, insert: closed ? insert : insert + ']]' },
            selection: { anchor: from + insert.length + 2 },
            userEvent: 'input.complete',
          })
        },
      })),
  }
}

const EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/avif': 'avif',
}

async function insertFiles(view: EditorView, list: File[], at: number, onError: (m: string) => void) {
  for (const f of list) {
    try {
      const stamp = new Date().toLocaleString('sv').replace(/\D/g, '')
      const pasted = !f.name || /^image\.\w+$/.test(f.name)
      const name = pasted ? `Pasted image ${stamp}.${EXT[f.type] ?? 'bin'}` : f.name.replace(/[\\/:*?"<>|#^[\]]/g, '-')
      const path = await api.attach(name, new Uint8Array(await f.arrayBuffer()))
      const pos = Math.min(at, view.state.doc.length)
      const insert = `![[${basename(path)}]]`
      view.dispatch({
        changes: { from: pos, insert },
        selection: { anchor: pos + insert.length },
        userEvent: 'input.paste',
      })
      at = pos + insert.length
    } catch (e) {
      onError((e as Error).message)
    }
  }
}

export interface SetupOptions {
  host: PreviewHost
  hint: string
  spellcheck: boolean
  onError(message: string): void
}

export function editorSetup(o: SetupOptions): Extension {
  return [
    history(),
    drawSelection(),
    dropCursor(),
    EditorView.lineWrapping,
    EditorState.allowMultipleSelections.of(true),
    indentUnit.of('    '),
    EditorState.tabSize.of(4),
    markdown({ base: markdownLanguage, codeLanguages: languages, extensions: journalSyntax, addKeymap: false }),
    markdownLanguage.data.of({ closeBrackets: { brackets: ['(', '['] } }),
    closeBrackets(),
    autocompletion({ override: [linkCompletions], icons: false }),
    search({ top: true }),
    highlightSelectionMatches({ minSelectionLength: 3 }),
    placeholder(o.hint),
    EditorView.contentAttributes.of({
      spellcheck: String(o.spellcheck),
      autocapitalize: 'sentences',
      'aria-label': 'Note',
    }),
    codeColours,
    previewHost.of(o.host),
    livePreview,
    Prec.high(
      keymap.of([
        { key: 'Mod-b', run: toggle('**') },
        { key: 'Mod-i', run: toggle('*') },
        { key: 'Mod-e', run: toggle('`') },
        { key: 'Mod-Shift-h', run: toggle('==') },
        { key: 'Mod-Shift-x', run: toggle('~~') },
        { key: 'Mod-k', run: link },
        { key: 'Mod-Enter', run: toggleTask },
        ...markdownKeymap,
      ]),
    ),
    keymap.of([
      ...closeBracketsKeymap,
      ...completionKeymap,
      { key: 'Tab', run: tab, shift: indentLess },
      ...searchKeymap.filter((k) => k.key !== 'Mod-Alt-g'),
      ...historyKeymap,
      ...defaultKeymap,
    ]),
    EditorView.domEventHandlers({
      paste(e, view) {
        const items = [...(e.clipboardData?.files ?? [])]
        const sel = view.state.selection.main
        if (items.length) {
          e.preventDefault()
          void insertFiles(view, items, sel.head, o.onError)
          return true
        }
        const text = e.clipboardData?.getData('text/plain').trim() ?? ''
        if (!sel.empty && /^https?:\/\/\S+$/.test(text)) {
          e.preventDefault()
          const label = view.state.sliceDoc(sel.from, sel.to)
          view.dispatch({
            changes: { from: sel.from, to: sel.to, insert: `[${label}](${text})` },
            userEvent: 'input.paste',
          })
          return true
        }
        return false
      },
      drop(e, view) {
        const items = [...(e.dataTransfer?.files ?? [])]
        if (!items.length) return false
        e.preventDefault()
        void insertFiles(
          view,
          items,
          view.posAtCoords({ x: e.clientX, y: e.clientY }) ?? view.state.doc.length,
          o.onError,
        )
        return true
      },
    }),
  ]
}
