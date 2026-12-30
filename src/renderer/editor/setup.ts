import type { CompletionContext, CompletionResult } from '@codemirror/autocomplete'
import {
  acceptCompletion,
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  closeCompletion,
  completionKeymap,
  completionStatus,
  selectedCompletion,
  selectedCompletionIndex,
} from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap, indentLess, indentMore } from '@codemirror/commands'
import { markdown, markdownKeymap, markdownLanguage } from '@codemirror/lang-markdown'
import { indentUnit, syntaxTree } from '@codemirror/language'
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search'
import type { Extension, StateCommand } from '@codemirror/state'
import { EditorSelection, EditorState, Prec } from '@codemirror/state'
import type { Command } from '@codemirror/view'
import { drawSelection, dropCursor, EditorView, keymap, placeholder } from '@codemirror/view'
import { CALLOUT_TYPES } from '../../shared/callouts.ts'
import { findLanguage } from '../../shared/languages.ts'
import { LinkResolver } from '../../shared/links.ts'
import { headingsIn } from '../../shared/parts.ts'
import { dirname, isHidden, isMarkdown } from '../../shared/paths.ts'
import { TAG_NAME } from '../../shared/tags.ts'
import { api } from '../api.ts'
import { files } from '../files.ts'
import { closeFences, fenceEnter } from './code.ts'
import { folding } from './fold.ts'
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

/** Offers a note's headings after [[Note#. */
async function headingCompletions(cx: CompletionContext): Promise<CompletionResult | null> {
  const m = cx.matchBefore(/\[\[[^[\]\n|#]*#[^[\]\n|#^]*$/)
  if (!m) return null
  const hash = m.text.indexOf('#')
  const target = m.text.slice(2, hash).trim()
  const path = target && files.current.resolver.resolve(target)
  if (target && (!path || !isMarkdown(path))) return null
  const text = path
    ? await api.readText(path).then(
        (r) => r.text,
        () => '',
      )
    : cx.state.doc.toString()
  if (cx.aborted) return null
  // Characters that would end the link are left out. They don't matter when it's followed.
  const names = headingsIn(text).map((h) =>
    h
      .replace(/[[\]|#^]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
  )
  return {
    from: m.from + hash + 1,
    validFor: /^[^[\]\n|#^]*$/,
    options: [...new Set(names)].filter(Boolean).map((label, i) => ({
      label,
      // In the order they come in the note.
      boost: -Math.min(i, 98),
      apply(view: EditorView, _c: unknown, from: number, to: number) {
        const closed = view.state.sliceDoc(to, to + 2) === ']]'
        view.dispatch({
          changes: { from, to, insert: closed ? label : `${label}]]` },
          selection: { anchor: from + label.length + 2 },
          userEvent: 'input.complete',
        })
      },
    })),
  }
}

const TAG_START = new RegExp(`(?:^|(?<=[\\s(]))#${TAG_NAME}$`, 'u')

async function tagCompletions(cx: CompletionContext): Promise<CompletionResult | null> {
  const m = cx.matchBefore(TAG_START)
  if (!m || /Code|Comment/.test(syntaxTree(cx.state).resolveInner(cx.pos, -1).name)) return null
  const typed = m.text.slice(1).toLowerCase()
  // What's been typed so far may itself be a tag by now, if the note was saved in the meantime.
  const tags = (await api.tags().catch(() => [])).filter((t) => {
    const name = t.name.toLowerCase()
    return name !== typed && name.startsWith(typed)
  })
  if (cx.aborted || !tags.length) return null
  return {
    from: m.from + 1,
    options: tags.map((t) => ({ label: t.name, type: 'tag', detail: String(t.count), boost: Math.min(t.count, 99) })),
  }
}

function calloutCompletions(cx: CompletionContext): CompletionResult | null {
  const m = cx.matchBefore(/^[> \t]*>[ \t]*\[!\w*$/)
  if (!m) return null
  return {
    from: m.from + m.text.lastIndexOf('!') + 1,
    validFor: /^\w*$/,
    options: CALLOUT_TYPES.map((label) => ({
      label,
      apply(view: EditorView, _c: unknown, from: number, to: number) {
        const closed = view.state.sliceDoc(to, to + 1) === ']'
        view.dispatch({
          changes: { from, to: closed ? to + 1 : to, insert: `${label}] ` },
          selection: { anchor: from + label.length + 2 },
          userEvent: 'input.complete',
        })
      },
    })),
  }
}

/** A tag list pops up while writing, so Enter must still end the line unless one was chosen with the arrows. */
const tagEnter: Command = (view) => {
  const { state } = view
  const tagging = completionStatus(state) === 'active' && selectedCompletion(state)?.type === 'tag'
  if (tagging && selectedCompletionIndex(state) === 0) closeCompletion(view)
  return false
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
      // The file list may not have caught up with the new file yet.
      const links = new LinkResolver(new Set([...files.current.list.map((x) => x.path), path]))
      const insert = `![[${links.linkText(path)}]]`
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

export const formatting = [
  { label: 'Bold', key: 'Mod-b', run: toggle('**') },
  { label: 'Italic', key: 'Mod-i', run: toggle('*') },
  { label: 'Inline code', key: 'Mod-e', run: toggle('`') },
  { label: 'Highlight', key: 'Mod-Shift-h', run: toggle('==') },
  { label: 'Strikethrough', key: 'Mod-Shift-x', run: toggle('~~') },
  { label: 'Insert link', key: 'Mod-k', run: link },
  { label: 'Toggle checkbox', key: 'Mod-Enter', run: toggleTask },
]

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
    markdown({ base: markdownLanguage, codeLanguages: findLanguage, extensions: journalSyntax, addKeymap: false }),
    markdownLanguage.data.of({ closeBrackets: { brackets: ['(', '['] } }),
    closeBrackets(),
    closeFences,
    // Before autocompletion, whose own Enter is just as high.
    Prec.highest(
      keymap.of([
        { key: 'Enter', run: tagEnter },
        { key: 'Tab', run: acceptCompletion },
      ]),
    ),
    autocompletion({
      override: [linkCompletions, headingCompletions, tagCompletions, calloutCompletions],
      icons: false,
    }),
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
    folding,
    Prec.high(keymap.of([...formatting, { key: 'Enter', run: fenceEnter }, ...markdownKeymap])),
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
