import { strFromU8, unzipSync } from 'fflate'
import { afterAll, expect, test } from 'vitest'
import { asDocx } from '../src/core/docx.ts'
import { asJson, asOnePage, asSite, gather } from '../src/core/export.ts'
import { toHtml } from '../src/core/markdown.ts'
import { Vault } from '../src/core/vault.ts'
import { parseCallout } from '../src/shared/callouts.ts'
import { findFootnotes } from '../src/shared/footnotes.ts'
import { NO_FILTER } from '../src/shared/search.ts'
import { countTags, findTags } from '../src/shared/tags.ts'
import { cleanup, device, FAST, PASSWORD, tmp } from './helpers.ts'

afterAll(cleanup)
const names = (s: string) => findTags(s).map((t) => t.name)
const html = (s: string, extra = {}) => toHtml(s, { href: () => null, image: () => null, ...extra })

test('tags in the text, leaving out things that only look like them', () => {
  expect(names('#one two #two-b/c, (#three) #été #日本 #🌱')).toEqual(['one', 'two-b/c', 'three', 'été', '日本', '🌱'])
  expect(names('# Heading\n#1 a#b [[x#y]] https://x.y/#z \\ ##no #2026')).toEqual([])
  expect(names('`#code` ``a ` #code`` #real')).toEqual(['real'])
  expect(names('#a\n```sh\n#no\n```\n#b\n> ~~~\n> #no\n> ~~~\n#c\n```\n#unclosed')).toEqual(['a', 'b', 'c'])
  expect(names('#work/ #a//b')).toEqual(['work', 'a/b'])
  const text = 'x #tag y'
  const [t] = findTags(text)
  expect(text.slice(t!.from, t!.to)).toBe('#tag')
})

test('tags in properties', () => {
  expect(names('---\ntags: [one, "two", three/four]\nother: [no]\n---\n#five')).toEqual([
    'one',
    'two',
    'three/four',
    'five',
  ])
  expect(names('---\ntitle: x #no\nTags:\n  - one\n  - "#two"\n  - 2026\naliases:\n  - no\n---')).toEqual([
    'one',
    'two',
  ])
  expect(names('---\ntag: one two\n---\n')).toEqual(['one', 'two'])
  const text = '---\ntags:\n  - one\n---\n'
  const [t] = findTags(text)
  expect(text.slice(t!.from, t!.to)).toBe('one')
})

test('counting tags puts each one under its parent, once per note', () => {
  const list = countTags([['work/ideas', 'work'], ['Work'], ['work-out'], ['a10', 'a2']])
  expect(list.map((t) => `${t.name} ${t.count}`)).toEqual(['a2 1', 'a10 1', 'work 2', 'work/ideas 1', 'work-out 1'])
})

test('searching by tag', async () => {
  const v = await Vault.create(await tmp(), PASSWORD, device('a'), FAST)
  await v.create('a.md', 'first\nthe #work/ideas list')
  await v.create('b.md', 'a #workshop and #Work')
  await v.create('c.md', '---\ntags: [work]\n---\nlist')
  await v.create('d.md', 'work, not tagged')
  const find = (q: string) => v.search(q, NO_FILTER, { dailyFolder: 'd', dailyFormat: 'YYYY-MM-DD' })
  const paths = (q: string) =>
    find(q)
      .map((h) => h.path)
      .sort()
  expect(paths('#work')).toEqual(['a.md', 'b.md', 'c.md'])
  expect(paths('#work/ideas')).toEqual(['a.md'])
  expect(paths('#works')).toEqual(['b.md'])
  expect(paths('#wor')).toHaveLength(3)
  expect(paths('#work list')).toEqual(['a.md', 'c.md'])
  expect(paths('#nothing')).toEqual([])
  const marked = find('#work').map((h) => h.matches.map((m) => m.text.slice(m.from, m.to)).join())
  expect(marked.sort()).toEqual(['#Work', '#work/ideas', 'work'])
  expect(v.tags().map((t) => `${t.name} ${t.count}`)).toEqual(['work 3', 'work/ideas 1', 'workshop 1'])
  await v.write('b.md', 'nothing now')
  expect(v.tags().map((t) => `${t.name} ${t.count}`)).toEqual(['work 2', 'work/ideas 1'])
})

test('callout heads', () => {
  expect(parseCallout('[!tip]- Read *this*')).toMatchObject({
    type: 'tip',
    color: 'teal',
    title: 'Read *this*',
    fold: '-',
  })
  expect(parseCallout('[!FAQ|right]')).toMatchObject({ type: 'faq', color: 'orange', title: '', name: 'Faq', fold: '' })
  expect(parseCallout('[!made-up]')).toMatchObject({ color: 'blue', name: 'Made up' })
  for (const s of ['[!]', '[note]', 'x [!note]', '[!note]x', '']) expect(parseCallout(s)).toBeNull()
})

test('callouts in web pages', () => {
  expect(html('> [!warning] Mind the **gap**\n> body\n>\n> - item\n\nafter')).toBe(
    '<div class="callout orange">\n<p class="callout-title">Mind the <strong>gap</strong></p>\n<p>body</p>\n<ul>\n<li>item</li>\n</ul>\n</div>\n<p>after</p>\n',
  )
  const closed = '> [!note]-\n> hidden'
  expect(html(closed)).toMatch(/^<details class="callout blue">\n<summary class="callout-title">Note<\/summary>/)
  expect(html(closed, { unfold: true })).toMatch(/^<details class="callout blue" open="">/)
  const nested = html('> [!note] Out\n> > [!bug] In\n> > deep\n>\n> last')
  expect(nested).toMatch(/blue[\s\S]*Out[\s\S]*red[\s\S]*In[\s\S]*deep[\s\S]*<\/div>\s*<p>last<\/p>\s*<\/div>/)
  expect(html('> plain')).toBe('<blockquote>\n<p>plain</p>\n</blockquote>\n')
  expect(html('> [!note] <script>x</script>')).not.toContain('<script')
})

test('footnotes: finding them, and in exports', async () => {
  const text = 'One[^1] and[^why].\n\n[^1]: First\n[^why]: Second *note*\n'
  const f = findFootnotes(text)
  expect(f.notes.get('why')).toEqual({ from: text.indexOf('[^why]:'), text: 'Second *note*' })
  expect(f.refs.get('why')).toBe(text.indexOf('[^why]'))

  const v = await Vault.create(await tmp(), PASSWORD, device('a'), FAST)
  await v.create('a.md', text + '\n> [!tip] Look\n> Again[^1], and inline^[like *this*]. #tagged')
  await v.create('b.md', 'Other[^1]\n\n[^1]: Elsewhere')
  const b = await gather(v, { kind: 'vault' })
  const page = await asOnePage(b, async () => null)
  const ids = [...page.matchAll(/id="([^"]+)"/g)].map((m) => m[1])
  expect(new Set(ids).size).toBe(ids.length)
  const links = [...page.matchAll(/href="#([^"]+)"/g)].map((m) => m[1])
  expect(links.length).toBeGreaterThan(6)
  for (const to of links) expect(ids).toContain(to)
  expect(strFromU8((await asSite(b)).get('a.html')!)).toContain('Second <em>note</em>')
  expect(JSON.parse(asJson(b)).notes[0].tags).toEqual(['tagged'])

  const doc = unzipSync(await asDocx(b, () => null))
  const notes = strFromU8(doc['word/footnotes.xml']!)
  for (const t of ['First', 'Second ', 'like ', 'Elsewhere']) expect(notes).toContain(t)
  const refs = [...strFromU8(doc['word/document.xml']!).matchAll(/<w:footnoteReference w:id="(\d+)"/g)].map((m) => m[1])
  expect(refs).toEqual(['1', '2', '3', '4'])
})
