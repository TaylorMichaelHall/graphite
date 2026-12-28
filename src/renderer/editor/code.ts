import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import type { EditorState, Extension, TransactionSpec } from '@codemirror/state'
import type { Command } from '@codemirror/view'
import { EditorView, WidgetType } from '@codemirror/view'
import type { SyntaxNode } from '@lezer/common'

/** The ``` block around a place, if there is one. */
export function fenceAt(s: EditorState, pos: number): SyntaxNode | null {
  let n: SyntaxNode | null = (ensureSyntaxTree(s, pos, 50) ?? syntaxTree(s)).resolve(pos, -1)
  while (n && n.name !== 'FencedCode') n = n.parent
  return n
}

/** The code in a block, without the marks of any quote or list it's in. */
export const codeIn = (s: EditorState, fence: SyntaxNode) =>
  fence
    .getChildren('CodeText')
    .map((n) => s.sliceDoc(n.from, n.to))
    .join('')

/** What a line needs in front to stay in the same quote or list as a block. */
function inset(s: EditorState, fence: SyntaxNode): string {
  const before = s.sliceDoc(s.doc.lineAt(fence.from).from, fence.from)
  return before.replace(/[^\s>]/g, ' ')
}

/** What typing a backtick does when it's the third on its line: adds the closing ones below. */
export function thirdTick(s: EditorState): TransactionSpec | null {
  const { main, ranges } = s.selection
  const at = main.head
  const line = s.doc.lineAt(at)
  if (ranges.length > 1 || !main.empty || at !== line.to || !/(^|[^`])``$/.test(line.text)) return null
  const typed = { from: at, insert: '`' }

  // Closing a block whose closing line is right below already: use that one.
  const around = fenceAt(s, at)
  const last = around?.getChildren('CodeMark')[1]
  if (around && last) {
    const own = /^[\s>]*``$/.test(line.text) && s.doc.lineAt(last.from)
    if (!own || own.number !== line.number + 1 || s.sliceDoc(last.from, own.to) !== '```') return null
    return { changes: [typed, { from: line.to, to: own.to }], selection: { anchor: at + 1 }, userEvent: 'input.type' }
  }

  const after = s.update({ changes: typed }).state
  const fence = fenceAt(after, at + 1)
  if (fence?.from !== at - 2) return null
  // An open block at the end means there's a closing line without an opening one, and this is it.
  const end = (ensureSyntaxTree(s, s.doc.length, 50) ?? syntaxTree(s)).topNode.lastChild
  if (end?.name === 'FencedCode' && end.from > at && end.getChildren('CodeMark').length === 1) return null
  return {
    changes: { from: at, insert: `\`${s.lineBreak}${inset(after, fence)}\`\`\`` },
    selection: { anchor: at + 1 },
    userEvent: 'input.type',
  }
}

export const closeFences: Extension = EditorView.inputHandler.of((view, from, to, text) => {
  if (text !== '`' || from !== to || view.state.readOnly || from !== view.state.selection.main.head) return false
  const spec = thirdTick(view.state)
  if (spec) view.dispatch(spec, { scrollIntoView: true })
  return !!spec
})

/** Enter in a block that's in a quote or list keeps the new line in there too. */
export const fenceEnter: Command = ({ state: s, dispatch }) => {
  const { main, ranges } = s.selection
  const fence = ranges.length === 1 && fenceAt(s, main.from)
  if (!fence || main.from < fence.from + 3 || main.to > fence.to) return false
  const lead = inset(s, fence)
  const line = s.doc.lineAt(main.from)
  const closing = fence.getChildren('CodeMark')[1]
  if (!lead || (closing && main.from >= closing.from)) return false
  const indent = line.from > fence.from ? line.text.slice(lead.length, main.from - line.from).match(/^\s*/)![0] : ''
  dispatch(s.update(s.replaceSelection(s.lineBreak + lead + indent), { scrollIntoView: true, userEvent: 'input' }))
  return true
}

const icon = (d: string) =>
  `<svg class="icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>`
const COPY = icon('M6 5.500h7.500v8H6zM10.500 5.500v-3H2.500v8H6')
const DONE = icon('M3 8.500 6.500 12 13 4.500')

/** A button in the corner of a code block, shown while the mouse is over the block. */
export class CopyCode extends WidgetType {
  override eq() {
    return true
  }
  toDOM(view: EditorView) {
    const el = document.createElement('span')
    el.className = 'cm-copy'
    const button = document.createElement('button')
    button.type = 'button'
    button.tabIndex = -1
    const say = (label: string, look: string) => {
      button.title = label
      button.setAttribute('aria-label', label)
      button.innerHTML = look
    }
    say('Copy code', COPY)
    let timer: ReturnType<typeof setTimeout> | undefined
    button.onmousedown = (e) => e.preventDefault()
    button.onclick = async () => {
      const fence = fenceAt(view.state, view.posAtDOM(el))
      if (!fence) return
      const ok = await navigator.clipboard.writeText(codeIn(view.state, fence)).then(
        () => true,
        () => false,
      )
      say(ok ? 'Copied' : 'Couldn’t copy', ok ? DONE : COPY)
      clearTimeout(timer)
      timer = setTimeout(() => say('Copy code', COPY), 1500)
    }
    el.append(button)
    return el
  }
  override ignoreEvent() {
    return true
  }
}

/** The copy button of the block a line is in. A block's lines are separate elements, so CSS can't find it. */
function buttonFor(target: EventTarget | null): Element | null {
  let line = (target as Element | null)?.closest?.('.cm-line.cm-block') ?? null
  while (line && !line.classList.contains('first')) {
    line = line.previousElementSibling
    if (!line?.classList.contains('cm-block') || line.classList.contains('last')) return null
  }
  return line?.querySelector('.cm-copy') ?? null
}
const near = (view: EditorView, button: Element | null) => {
  for (const b of view.contentDOM.querySelectorAll('.cm-copy.near')) if (b !== button) b.classList.remove('near')
  button?.classList.add('near')
}
export const copyOnHover: Extension = EditorView.domEventHandlers({
  mouseover: (e, view) => near(view, buttonFor(e.target)),
  mouseleave: (_, view) => near(view, null),
})
