import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { EditorState } from '@codemirror/state'
import { expect, test } from 'vitest'
import { headings, sections } from '../src/renderer/editor/fold.ts'
import { livePreview } from '../src/renderer/editor/preview.ts'
import { journalSyntax } from '../src/renderer/editor/syntax.ts'
import { excerpt } from '../src/shared/parts.ts'

const state = (doc: string) =>
  EditorState.create({
    doc,
    extensions: [markdown({ base: markdownLanguage, extensions: journalSyntax }), livePreview],
  })
const titles = (doc: string) => headings(state(doc)).map((h) => `${h.level} ${h.title}`)
const parts = (doc: string) => sections(state(doc)).map((x) => doc.slice(x.from, x.to))

test('headings, as they read', () => {
  expect(titles('# One\n### Three ##\nTwo\n---\n#not one\n#\n')).toEqual(['1 One', '3 Three', '2 Two', '1 '])
  expect(titles('# **Bold** *and* `code` ==here==[^1] \\* a_b')).toEqual(['1 Bold and code here * a_b'])
  expect(titles('# [site](https://x.y "t") [[Note]] [[Note|shown]] [[Note#Part]] #tag')).toEqual([
    '1 site Note shown Note › Part #tag',
  ])
  expect(titles('---\ntags: a\n---\n# Real\n```\n# no\n```\n> # no\n')).toEqual(['1 Real'])
})

test('what folds under each heading', () => {
  expect(parts('# A\na\n\n## B\nb\n\n\n# C\n\n# D')).toEqual(['\na\n\n## B\nb', '\nb', '', ''])
  expect(parts('A\n===\ntext\n')).toEqual(['\ntext'])
})

test('what folds under each list item', () => {
  expect(parts('- a\n  - b\n    more\n\n- c\n\nend')).toEqual(['\n  - b\n    more', '\n    more', ''])
  expect(parts('- - x\n  - y')).toEqual(['\n  - y', ''])
  expect(parts('> - a\n>   - b')).toEqual([])
})

test('a huge note is read to its end, a bit at a time', () => {
  const s = state(`${'# H\n\nSome *text* here.\n\n'.repeat(20_000)}# Last`)
  for (let i = 0; i < 500 && sections(s, 10).at(-1)!.title !== 'Last'; i++);
  expect(sections(s)).toHaveLength(20_001)
})

test('an excerpt is the plain words of a note', () => {
  expect(
    excerpt(
      '---\ntags: [a]\n---\n# Morning\n\n> [!tip] Warm the *oven*\n\n- [x] see [[Ana|her]] and [[Note#Top]]\n  1. a [site](https://x.y), ~~no~~ `code`[^1]\n\n---\n\n![[pic.png]] 2 * 3 * 4\n\n```js\nlet a = "**"\n```\n\n[^1]: small print',
    ),
  ).toBe('Warm the oven see her and Note#Top a site, no code 2 * 3 * 4 let a = "**" small print')
  expect(excerpt('# Morning\n\n## Evening\n')).toBe('Morning Evening')
  expect(excerpt('![[pic.png]]')).toBe('')
  expect(excerpt('word '.repeat(200)).length).toBeLessThan(402)
})
