import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { EditorState } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { expect, test } from 'vitest'
import { codeIn, fenceAt, fenceEnter, thirdTick } from '../src/renderer/editor/code.ts'

/** A note with | where the cursor is. */
const note = (text: string) =>
  EditorState.create({
    doc: text.replace('|', ''),
    selection: { anchor: text.indexOf('|') },
    extensions: markdown({ base: markdownLanguage }),
  })
const show = (s: EditorState) => {
  const { head } = s.selection.main
  return `${s.sliceDoc(0, head)}|${s.sliceDoc(head)}`
}
const tick = (text: string) => {
  const s = note(text)
  const spec = thirdTick(s)
  return spec && show(s.update(spec).state)
}
const enter = (text: string) => {
  let s = note(text)
  const done = fenceEnter({
    state: s,
    dispatch: (tr: { state: EditorState }) => (s = tr.state),
  } as unknown as EditorView)
  return done && show(s)
}

test('the third backtick adds the closing line', () => {
  expect(tick('``|')).toBe('```|\n```')
  expect(tick('before\n\n``|\nafter')).toBe('before\n\n```|\n```\nafter')
  expect(tick('``|\n\n```\nanother\n```')).toBe('```|\n```\n\n```\nanother\n```')
  expect(tick('> ``|')).toBe('> ```|\n> ```')
  expect(tick('- ``|')).toBe('- ```|\n  ```')
  expect(tick('> 1. ``|')).toBe('> 1. ```|\n>    ```')
})

test('and nothing more where that would be in the way', () => {
  for (const text of [
    '`|',
    'some ``|',
    '```|',
    '``| rest',
    '    ``|', // indented code
    '```js\ncode\n``|', // closing by hand
    '```\na\n``|\nb\n```',
    '``|\ncode\n```', // the opening line of a block that lost it
  ])
    expect(tick(text), text).toBe(null)
})

test('closing by hand right above the closing line uses that one', () => {
  expect(tick('```js\ncode\n``|\n```\nafter')).toBe('```js\ncode\n```|\nafter')
  expect(tick('> ```\n> code\n> ``|\n> ```')).toBe('> ```\n> code\n> ```|')
})

test('Enter stays in the quote or list', () => {
  expect(enter('> ```js|\n> ```')).toBe('> ```js\n> |\n> ```')
  expect(enter('- ```|\n  ```')).toBe('- ```\n  |\n  ```')
  expect(enter('- ```\n    if x:|\n  ```')).toBe('- ```\n    if x:\n    |\n  ```')
  for (const text of ['```js|\n```', '> text|', '> ```\n> x\n> ```|', '> |```\n> ```'])
    expect(enter(text), text).toBe(false)
})

test('copies only the code', () => {
  const code = (text: string) => {
    const s = note(`${text}|`)
    return codeIn(s, fenceAt(s, s.doc.line(1).to)!)
  }
  expect(code('```js\na\n\n  b\n```')).toBe('a\n\n  b')
  expect(code('> ```\n> a\n>\n> b\n> ```')).toBe('a\n\nb')
  expect(code('- ```\n  a\n    b\n  ```')).toBe('a\n  b')
  expect(code('```\nnot closed')).toBe('not closed')
  expect(code('```\n```')).toBe('')
})
