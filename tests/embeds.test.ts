import { strFromU8, unzipSync } from 'fflate'
import { afterAll, expect, test } from 'vitest'
import { asDocx } from '../src/core/docx.ts'
import { asMarkdown, asOnePage, asSite, gather } from '../src/core/export.ts'
import { Vault } from '../src/core/vault.ts'
import { cutPart, EMBED_LINE, findPart, headingsIn } from '../src/shared/parts.ts'
import { cleanup, device, FAST, PASSWORD, tmp } from './helpers.ts'

afterAll(cleanup)

const NOTE = `---
title: x
---
Intro[^1]

# One

first

## Same **bold**

under one

\`\`\`
# not a heading
\`\`\`

# Two

## Same bold

under two[^1]

A paragraph
over two lines ^para

- item ^item
    - under it
- next

| a |
|---|

^table

[^1]: A note`

test('finding a heading', () => {
  expect(headingsIn(NOTE)).toEqual(['One', 'Same **bold**', 'Two', 'Same bold'])
  const at = (h: string) => {
    const p = findPart(NOTE, h)
    return p && NOTE.slice(p.from, p.to)
  }
  expect(at('one')).toMatch(/^# One\n[\s\S]*```\n$/)
  expect(at('Same bold')).toContain('under one')
  expect(at('Two#Same bold')).toMatch(/^## Same bold\n\nunder two/)
  expect(at('not a heading')).toBeNull()
  expect(at('One#Two')).toBeNull()
  expect(headingsIn('A\n===\n- b\n---\nc\n---\n')).toEqual(['A', 'c'])
})

test('cutting out what an embed shows', () => {
  expect(cutPart(NOTE, '')).toMatch(/^Intro/)
  expect(cutPart(NOTE, 'Two')).toMatch(/\[\^1\]: A note$/)
  // The footnote is written further down than this part.
  expect(cutPart('# A\nx[^n]\n# B\n[^n]: there', 'A')).toBe('# A\nx[^n]\n\n[^n]: there')
  expect(cutPart(NOTE, '^para')).toBe('A paragraph\nover two lines')
  expect(cutPart(NOTE, '^item')).toBe('- item\n    - under it')
  expect(cutPart(NOTE, 'Two#^table')).toBe('| a |\n|---|')
  expect(cutPart(NOTE, '^nope')).toBeNull()
  expect(cutPart('', '')).toBe('')
})

test('an embed needs a line to itself', () => {
  for (const s of ['![[a]]', '  ![[a#b|c]] ', '- ![[a]]', '> - ![[a]]', '1. ![[a]]']) expect(s).toMatch(EMBED_LINE)
  for (const s of ['x ![[a]]', '![[a]] x', '[[a]]', '![[a]] ![[b]]']) expect(s).not.toMatch(EMBED_LINE)
})

test('embeds in exports', async () => {
  const v = await Vault.create(await tmp(), PASSWORD, device('a'), FAST)
  await v.create(
    'Main.md',
    'Before\n![[Part#Deep]]\nAfter ![[Part]] here\n\n- ![[Part#Deep|Named]]\n\n![[Gone]]\n\nmine[^1]\n\n[^1]: Main note',
  )
  await v.create(
    'Part.md',
    'SECRET top\n\n# Deep\n\ndeep text[^1] [[#Deep]]\n\n![[Loop]]\n\n![[p.png]]\n\n[^1]: Part note',
  )
  await v.create('Loop.md', 'loop text\n\n![[Main]]\n\n![[Loop]]')
  await v.create('p.png', new Uint8Array([1, 2, 3]))
  const b = await gather(v, { kind: 'note', path: 'Main.md' })
  expect(b.docs.map((d) => d.path)).toEqual(['Main.md'])
  expect([b.others, b.inner]).toEqual([[], ['p.png']])

  const page = await asOnePage(b, async (p) => `data:${p}`)
  const text = page.slice(page.indexOf('<body>')).replace(/<[^>]+>/g, ' ')
  expect(text.match(/deep text/g)).toHaveLength(2)
  expect(text.match(/loop text/g)).toHaveLength(2)
  expect(text).not.toContain('SECRET')
  expect(text).toMatch(/Before\s+Part › Deep\s+Deep\s+deep text/)
  expect(text).toContain('Named')
  expect(page).toContain('src="data:p.png"')
  const ids = [...page.matchAll(/id="([^"]+)"/g)].map((m) => m[1])
  expect(new Set(ids).size).toBe(ids.length)
  for (const m of page.matchAll(/href="#([^"]+)"/g)) expect(ids).toContain(m[1])

  const site = await asSite(await gather(v, { kind: 'vault' }))
  const main = strFromU8(site.get('Main.html')!)
  expect(main).toContain('<a href="Part.html#deep">Part › Deep</a>')
  // Each note stops where it would show itself again.
  expect(strFromU8(site.get('Loop.html')!).match(/deep text/g)).toHaveLength(2)
  expect(strFromU8((await asMarkdown(b, false)).get('Main.md')!)).toContain('![[Part#Deep]]')
  expect((await asMarkdown(b, false)).has('p.png')).toBe(false)
  expect(strFromU8((await asMarkdown(await gather(v, { kind: 'vault' }), true)).get('Main.md')!)).toContain(
    'After [Part](Part.md) here',
  )

  const doc = unzipSync(await asDocx(b, () => ({ width: 1, height: 1, type: 'png' })))
  const xml = strFromU8(doc['word/document.xml']!)
  expect(xml.match(/deep text/g)).toHaveLength(2)
  expect(xml).not.toContain('SECRET')
  const refs = [...xml.matchAll(/<w:footnoteReference w:id="(\d+)"/g)].map((m) => m[1]!)
  expect(refs).toHaveLength(3)
  expect(new Set(refs).size).toBe(3)
  const notes = strFromU8(doc['word/footnotes.xml']!)
  expect(notes.match(/Part note/g)).toHaveLength(2)
  expect(notes.match(/Main note/g)).toHaveLength(1)
})
