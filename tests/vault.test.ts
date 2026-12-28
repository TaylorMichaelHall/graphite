import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterAll, expect, test } from 'vitest'
import { Vault } from '../src/core/vault.ts'
import { NO_FILTER } from '../src/shared/search.ts'
import { allBytes, cleanup, contents, device, FAST, PASSWORD, tmp } from './helpers.ts'

afterAll(cleanup)
const make = async (dir?: string) => Vault.create(dir ?? (await tmp()), PASSWORD, device('a'), FAST)

test('round trip, and nothing readable reaches the disk', async () => {
  const v = await make()
  await v.create('daily_notes/2026-12-24.md', 'SECRETBODY dear diary')
  await v.write('.graphite/sync.json', '{"secretAccessKey":"SECRETKEY"}')
  await v.rename([['daily_notes/2026-12-24.md', 'SECRETTITLE.md']])
  await v.close()
  for (const f of await allBytes(v.folder.root)) {
    expect(f.name).not.toMatch(/SECRET|daily|2026/)
    expect(f.data.toString('latin1')).not.toMatch(/SECRET|daily_notes|\.md/)
  }
  const again = await Vault.open(v.folder.root, PASSWORD, device('a'))
  expect(await contents(again)).toEqual({
    'SECRETTITLE.md': 'SECRETBODY dear diary',
    '.graphite/sync.json': '{"secretAccessKey":"SECRETKEY"}',
  })
})

test('wrong password, changed password, tampered header', async () => {
  const v = await make()
  await v.create('a.md', 'x')
  await expect(Vault.open(v.folder.root, 'nope', device('a'))).rejects.toThrow('doesn’t open')
  await expect(v.changePassword('nope', 'new')).rejects.toThrow('doesn’t open')
  await v.changePassword(PASSWORD, 'new')
  await v.close()
  await expect(Vault.open(v.folder.root, PASSWORD, device('a'))).rejects.toThrow('doesn’t open')
  const w = await Vault.open(v.folder.root, 'new', device('a'))
  expect(await contents(w)).toEqual({ 'a.md': 'x' })
  const file = path.join(v.folder.root, 'vault.json')
  const h = JSON.parse(await readFile(file, 'utf8'))
  await writeFile(file, JSON.stringify({ ...h, revision: 99 }))
  await expect(Vault.open(v.folder.root, 'new', device('a'))).rejects.toThrow('altered')
  await writeFile(file, JSON.stringify({ ...h, kdf: { ...h.kdf, mem: 8192 } }))
  await expect(Vault.open(v.folder.root, 'new', device('a'))).rejects.toThrow('key settings')
})

test('a damaged or swapped object is detected', async () => {
  const v = await make()
  await v.create('a.bin', new Uint8Array([1, 2, 3]))
  await v.create('b.bin', new Uint8Array([4, 5, 6]))
  const [x, y] = await allBytes(path.join(v.folder.root, 'objects'))
  await writeFile(x!.name, y!.data)
  const results = await Promise.allSettled([v.readBytes('a.bin'), v.readBytes('b.bin')])
  expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
})

test('rename rewrites links that need it and leaves the rest', async () => {
  const v = await make()
  await v.create('Ideas.md', 'self [[Ideas]]')
  await v.create('log.md', '[[ideas#Top|x]] ![[Ideas]] [[Other]] [[missing]] `keep`')
  await v.create('Other.md', '')
  await v.rename([['Ideas.md', 'deep/Plans.md']])
  expect(await contents(v)).toEqual({
    'deep/Plans.md': 'self [[Plans]]',
    'log.md': '[[Plans#Top|x]] ![[Plans]] [[Other]] [[missing]] `keep`',
    'Other.md': '',
  })
  await v.rename([['deep/Plans.md', 'moved/Plans.md']])
  expect((await contents(v))['log.md']).toContain('[[Plans#Top|x]]')
  await expect(v.rename([['Other.md', 'LOG.md']])).rejects.toThrow('already exists')
  await v.rename([['Other.md', 'other.md']])
  expect(v.exists('other.md') && !v.exists('Other.md')).toBe(true)
  expect(v.movedTo('Ideas.md')).toBe('moved/Plans.md')
  expect(v.deleted()).toEqual([])
  expect(v.history('moved/Plans.md').length).toBeGreaterThan(0)
})

test('saving over a version changed underneath merges', async () => {
  const v = await make()
  await v.create('a.md', 'one\ntwo\nthree')
  const { blob } = await v.readText('a.md')
  await v.write('a.md', 'ONE\ntwo\nthree')
  expect((await v.saveText('a.md', 'one\ntwo\nTHREE', blob)).text).toBe('ONE\ntwo\nTHREE')
})

test('delete, list deleted, restore; history thins', async () => {
  let t = 1_700_000_000_000
  const v = await Vault.create(
    await tmp(),
    PASSWORD,
    device('a', () => t),
    FAST,
  )
  for (let i = 0; i < 100; i++) {
    t += 60_000
    await v.write('a.md', `draft ${i}`)
  }
  const n = v.history('a.md').length
  expect(n).toBeGreaterThan(8)
  expect(n).toBeLessThan(14)
  await v.remove(['a.md'])
  const [d] = v.deleted()
  expect(d!.path).toBe('a.md')
  await v.restore('a.md', d!.blob)
  expect((await v.readText('a.md')).text).toBe('draft 99')
})

test('undelete puts files back as they were; erase leaves nothing behind', async () => {
  const v = await make()
  const secret = async () => (await v.describe()).filter((f) => f.path.startsWith('objects/')).length
  await v.create('keep.md', 'keep')
  const before = await secret()
  await v.create('old name.md', 'first draft')
  await v.write('old name.md', 'second draft')
  await v.rename([['old name.md', 'dir/new.md']])
  await v.create('dir/pic.png', new Uint8Array([1, 2, 3]))
  const was = v.list()
  await v.remove(['dir/new.md', 'dir/pic.png'])
  expect(v.deleted().map((d) => d.path)).toEqual(['dir/new.md', 'dir/pic.png'])
  await v.undelete(['dir/new.md', 'dir/pic.png'])
  expect(v.list()).toEqual(was)
  expect(v.deleted()).toEqual([])

  await v.erase(['keep.md', 'dir/new.md']) // neither is in the trash
  expect(v.list()).toEqual(was)
  await v.remove(['dir/new.md', 'dir/pic.png'])
  await v.erase(['dir/new.md', 'dir/pic.png'])
  expect(v.deleted()).toEqual([])
  expect(v.history('dir/new.md').filter((x) => x.blob)).toEqual([])
  expect(await secret()).toBe(before)
  // The name can be used again.
  await v.create('dir/new.md', 'fresh')
  await v.remove(['dir/new.md'])
  await v.undelete(['dir/new.md'])
  expect((await v.readText('dir/new.md')).text).toBe('fresh')
})

test('erasing one note keeps text another still uses', async () => {
  const v = await make()
  await v.create('a.md', 'same')
  await v.create('b.md', 'same')
  await v.remove(['a.md'])
  await v.erase(['a.md'])
  expect((await v.readText('b.md')).text).toBe('same')
  expect(Buffer.from(await v.readBytes('b.md')).toString()).toBe('same')
})

test('search and backlinks', async () => {
  const v = await make()
  await v.create('Garden.md', 'tomatoes')
  await v.create('log.md', 'line\nplanted in [[garden]] today')
  expect(v.backlinks('Garden.md')).toMatchObject([{ path: 'log.md', text: 'planted in [[garden]] today' }])
  const find = (q: string) => v.search(q, NO_FILTER, { dailyFolder: '', dailyFormat: 'YYYY-MM-DD' })
  const [hit] = find('planted today')
  expect(hit!.path).toBe('log.md')
  const m = find('PLANTED')[0]!.matches[0]!
  expect(m.text.slice(m.from, m.to)).toBe('planted')
  expect(find('garden')[0]!.path).toBe('Garden.md')
})

const png = (n: number) => new Uint8Array([137, 80, 78, 71, n])

test('rename follows standard links and pictures too', async () => {
  const v = await make()
  await v.create('attachments/my photo (1).png', png(1))
  await v.create('attachments/dot.png', png(2))
  await v.create('Plan.md', '')
  await v.create(
    'log.md',
    [
      '![a|200](attachments/my%20photo%20%281%29.png "Title")',
      '![b](<attachments/my photo (1).png>)',
      '[![c](./attachments/dot.png)](https://example.com/attachments/dot.png)',
      '![d](dot.png) ![[dot.png|50]]',
      '[plan](Plan.md#Top) [gone](nowhere.png) [top](#Top)',
    ].join('\n'),
  )
  await v.rename([
    ['attachments/my photo (1).png', 'pics/new photo (2).png'],
    ['attachments/dot.png', 'pics/spot.png'],
    ['Plan.md', 'deep/Scheme.md'],
  ])
  expect((await contents(v))['log.md']).toBe(
    [
      '![a|200](pics/new%20photo%20%282%29.png "Title")',
      '![b](<pics/new photo %282%29.png>)',
      '[![c](pics/spot.png)](https://example.com/attachments/dot.png)',
      '![d](spot.png) ![[spot.png|50]]',
      '[plan](Scheme.md#Top) [gone](nowhere.png) [top](#Top)',
    ].join('\n'),
  )
  expect((await v.unused()).files).toEqual([])
})

test('an attached file never shares its name with one in another folder', async () => {
  const v = await make()
  await v.create('some/long/trip/Photo.png', png(1))
  expect(await v.createUnique('attachments/photo.png', png(2), true)).toBe('attachments/photo 2.png')
  expect(await v.createUnique('attachments/photo.png', png(3))).toBe('attachments/photo.png')
})

test('unused media leaves out anything a note might use', async () => {
  const v = await make()
  const used = [
    'wiki.png',
    'a/standard (1).png',
    'a/relative.jpg',
    'a/in html.png',
    'cover.webp',
    'Caf\u00e9 100%.png',
    'board.png',
    'talk.pdf',
  ]
  for (const [i, p] of used.entries()) await v.create(p, png(i))
  for (const p of ['twin.png', 'b/twin.png', 'old.png', 'clip.mp4', '.hidden/x.png', 'data.csv'])
    await v.create(p, png(99))
  await v.create('gone.md', '![[old.png]]')
  await v.remove(['gone.md'])
  await v.create(
    'x/note.md',
    [
      '---\ncover: "cover.webp"\n---',
      '![[WIKI.png|300]] ![](a/standard%20(1).png)',
      '![](../a/relative.jpg) <img src="../a/in%20html.png">',
      '![](../Cafe%CC%81%20100%25.png) [slides](talk.pdf)',
      '![[b/twin.png]]',
    ].join('\n'),
  )
  await v.create('plan.canvas', '{"nodes":[{"file":"board.png"}]}')
  const { files, unread } = await v.unused()
  expect(files.map((f) => f.path).sort()).toEqual(['clip.mp4', 'old.png', 'twin.png'])
  expect(unread).toEqual([])
})
