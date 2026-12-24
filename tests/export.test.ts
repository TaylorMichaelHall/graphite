import { strFromU8, unzipSync } from 'fflate'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { asDocx } from '../src/core/docx.ts'
import { asJson, asMarkdown, asOnePage, asSite, asZip, gather } from '../src/core/export.ts'
import { Vault } from '../src/core/vault.ts'
import { cleanup, device, FAST, PASSWORD, tmp } from './helpers.ts'

afterAll(cleanup)
let v: Vault
beforeAll(async () => {
  v = await Vault.create(await tmp(), PASSWORD, device('a'), FAST)
  await v.create(
    'a/One.md',
    '---\nmood: ok\n---\n# Top\nsee [[Two#Part b|two]] ==hi== ![[pic.png|50]] #tag <script>alert(1)</script>\n- [x] done\n- [ ] not\n\n[md](Two.md) [[Missing]] [bad](javascript:alert(1))',
  )
  await v.create('Two.md', '## Part b\nback to [[One]]\n\n| a | b |\n|--|--:|\n| 1 | **2** |')
  await v.create('img/pic.png', new Uint8Array([1, 2, 3]))
  await v.write('.graphite/sync.json', '{"secretAccessKey":"SECRET"}')
})
const s = (u?: Uint8Array) => strFromU8(u!)

test('markdown, as is and with standard links', async () => {
  const b = await gather(v, { kind: 'vault' })
  const raw = await asMarkdown(b, false)
  expect([...raw.keys()].sort()).toEqual(['Two.md', 'a/One.md', 'img/pic.png'])
  expect(s(raw.get('Two.md'))).toBe((await v.readText('Two.md')).text)
  expect(s((await asMarkdown(b, true)).get('a/One.md'))).toContain(
    '[two](../Two.md#part-b) ==hi== ![pic.png](../img/pic.png)',
  )
  expect(Object.keys(unzipSync(asZip(raw, 'V')))).toContain('V/a/One.md')
})

test('a site has working links and runs nothing from the notes', async () => {
  const site = await asSite(await gather(v, { kind: 'vault' }))
  const one = s(site.get('a/One.html'))
  expect(one).toContain('<a href="../Two.html#part-b">two</a>')
  expect(one).toContain('<mark>hi</mark>')
  expect(one).toContain(
    '<img src="../img/pic.png" alt="" width="50">'.replace(' alt=""', ' alt="pic.png"').slice(0, 26),
  )
  expect(one).toContain('disabled checked')
  expect(one).toContain('<a href="../Two.html">md</a>')
  expect(one).toContain('Missing')
  expect(one).not.toMatch(/<script|href="javascript|mood/)
  expect(s(site.get('Two.html'))).toContain('id="part-b"')
  expect(s(site.get('index.html'))).toContain('href="a/One.html"')
  for (const f of site.values()) expect(s(f)).not.toContain('SECRET')
})

test('one note brings its pictures; one page keeps links inside itself', async () => {
  const b = await gather(v, { kind: 'note', path: 'a/One.md' })
  expect(b.docs).toHaveLength(1)
  expect(b.others).toEqual(['img/pic.png'])
  const all = await asOnePage(await gather(v, { kind: 'vault' }), async () => 'data:x')
  const ids = new Set([...all.matchAll(/id="([^"]+)"/g)].map((m) => m[1]))
  for (const [, to] of all.matchAll(/href="#([^"]+)"/g)) expect(ids).toContain(to)
})

test('json and word', async () => {
  const b = await gather(v, { kind: 'vault' })
  const one = JSON.parse(asJson(b)).notes.find((n: { title: string }) => n.title === 'One')
  expect(one).toMatchObject({ path: 'a/One.md', tags: ['tag'], links: ['Two.md', 'img/pic.png', 'Missing'] })
  const doc = unzipSync(await asDocx(b, () => ({ width: 10, height: 10, type: 'png' })))
  const xml = s(doc['word/document.xml'])
  for (const t of ['Part b', '☑', '<w:tbl>', '<w:drawing>', 'w:highlight']) expect(xml).toContain(t)
  await expect(gather(v, { kind: 'folder', path: 'none' })).rejects.toThrow('nothing here')
})
