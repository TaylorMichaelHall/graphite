import { cp, readdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { afterAll, expect, test } from 'vitest'
import { Vault } from '../src/core/vault.ts'
import type { Dev } from './fleet.ts'
import { attach, fleet, settle } from './fleet.ts'
import { allBytes, cleanup, contents, device, FAST, MemoryRemote, PASSWORD, tmp } from './helpers.ts'

afterAll(cleanup)

test('two devices writing the same new daily note offline keep both entries', async () => {
  const r = new MemoryRemote()
  const [a, b] = (await fleet(2, r)) as [Dev, Dev]
  await a.v.create('daily_notes/2026-12-24.md', 'laptop thought\n')
  await b.v.create('daily_notes/2026-12-24.md', 'desktop thought\n')
  const end = await settle([a, b])
  expect(end['daily_notes/2026-12-24.md']).toBe('laptop thought\ndesktop thought\n')
  const n = r.puts.length
  await settle([a, b])
  expect(r.puts.length).toBe(n) // quiet once in agreement
})

test('three-way merge, edit beats delete, binary conflicts keep both', async () => {
  const r = new MemoryRemote()
  const [a, b] = (await fleet(2, r)) as [Dev, Dev]
  await a.v.create('n.md', 'one\ntwo\nthree')
  await a.v.create('gone.md', 'text')
  await a.v.create('p.png', new Uint8Array([1]))
  await settle([a, b])
  await a.v.write('n.md', 'ONE\ntwo\nthree')
  await b.v.write('n.md', 'one\ntwo\nTHREE')
  await a.v.remove(['gone.md'])
  await b.v.write('gone.md', 'text, edited')
  await a.v.write('p.png', new Uint8Array([2]))
  await b.v.write('p.png', new Uint8Array([3]))
  const end = await settle([a, b])
  expect(end['n.md']).toBe('ONE\ntwo\nTHREE')
  expect(end['gone.md']).toBe('text, edited')
  expect(Object.keys(end).filter((p) => p.endsWith('.png'))).toHaveLength(2)
})

test('deleting forever reaches every device, but not over newer work', async () => {
  const r = new MemoryRemote()
  const [a, b] = (await fleet(2, r, undefined, device)) as [Dev, Dev]
  const objects = async (v: Vault) => (await v.folder.list('objects')).length
  for (const p of ['x.md', 'y.md', 'z.md']) {
    await a.v.create(p, `${p} one`)
    await a.v.write(p, `${p} two`)
  }
  await settle([a, b])
  await a.v.remove(['x.md', 'y.md', 'z.md'])
  await settle([a, b])
  expect(b.v.deleted()).toHaveLength(3)

  await a.v.erase(['x.md', 'y.md', 'z.md'])
  expect(await objects(a.v)).toBe(0)
  // Meanwhile, offline, one is put back and another written again.
  await b.v.undelete(['y.md'])
  await b.v.create('z.md', 'z.md three')
  expect(await settle([a, b])).toEqual({ 'y.md': 'y.md two', 'z.md': 'z.md three' })
  for (const d of [a, b]) {
    expect(d.v.deleted()).toEqual([])
    expect(d.v.history('x.md').filter((x) => x.blob)).toEqual([])
    expect(await objects(d.v)).toBe(2)
  }
  const n = r.puts.length
  await settle([a, b])
  expect(r.puts.length).toBe(n)
})

test('concurrent edits after a long offline stretch still find their base', async () => {
  let t = 1_700_000_000_000
  const r = new MemoryRemote()
  const [a, b] = (await fleet(2, r, () => (t += 1000))) as [Dev, Dev]
  await a.v.create('n.md', Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n'))
  await settle([a, b])
  for (let i = 0; i < 60; i++) {
    t += 11 * 60_000
    await a.v.write('n.md', (await a.v.readText('n.md')).text.replace(/^line 0.*$/m, `line 0 a${i}`))
    await b.v.write('n.md', (await b.v.readText('n.md')).text.replace(/^line 29.*$/m, `line 29 b${i}`))
  }
  const end = await settle([a, b])
  expect(end['n.md']!.split('\n')).toHaveLength(30)
  expect(end['n.md']).toContain('line 0 a59')
  expect(end['n.md']).toContain('line 29 b59')
})

test('others never see a half-finished push', async () => {
  const r = new MemoryRemote()
  const [a, b] = (await fleet(2, r)) as [Dev, Dev]
  await settle([a, b])
  for (let i = 0; i < 5; i++) await a.v.create(`${i}.md`, `body ${i}`)
  const put = r.put.bind(r)
  r.put = async (k, d) => {
    if (k.startsWith('devices/')) throw new Error('power cut')
    return put(k, d)
  }
  await expect(a.s.sync()).rejects.toThrow('power cut')
  r.put = put
  await b.s.sync()
  expect(b.v.paths()).toEqual([])
  expect(Object.keys(await settle([a, b]))).toHaveLength(5)
})

test('typing on after both devices merged the same edits doesn’t repeat a line', async () => {
  // Whichever of the two edits is newer.
  for (const first of [0, 1]) {
    let t = Date.now()
    const r = new MemoryRemote()
    const devs = (await fleet(2, r, () => (t += 1000))) as [Dev, Dev]
    const [a, b] = devs
    await a.v.create('n.md', 'top\n\nmiddle\n\nbottom')
    await settle(devs)
    const edits = [
      () => a.v.write('n.md', 'A was here. top\n\nmiddle\n\nbottom'),
      () => b.v.write('n.md', 'top\n\nmiddle\n\nbottom B was here.'),
    ]
    await edits[first]!()
    await edits[1 - first]!()
    const both = () => Promise.all(devs.map((d) => d.s.sync()))
    await both() // Each sends its own edit,
    await both() // and each merges the other's.
    for (const d of devs)
      expect((await d.v.readText('n.md')).text).toBe('A was here. top\n\nmiddle\n\nbottom B was here.')
    await a.v.write('n.md', 'A was here. Bye. top\n\nmiddle\n\nbottom B was here.')
    expect(await settle(devs)).toEqual({ 'n.md': 'A was here. Bye. top\n\nmiddle\n\nbottom B was here.' })
  }
})

test('password changes travel; a foreign vault is refused; the bucket reveals nothing', async () => {
  const r = new MemoryRemote()
  const [a, b] = (await fleet(2, r)) as [Dev, Dev]
  await a.v.create('SECRETNAME.md', 'SECRETBODY')
  await settle([a, b])
  await a.v.changePassword(PASSWORD, 'new')
  await a.s.sync()
  const b2 = attach(b.v, r)
  await b2.s.sync()
  await b.v.close()
  await Vault.open(b.v.folder.root, 'new', device('d1'))
  const other = attach(await Vault.create(await tmp(), PASSWORD, device('zz'), FAST), r)
  await expect(other.s.sync()).rejects.toThrow('different vault')
  for (const [k, f] of r.files) expect(k + Buffer.from(f.data).toString('latin1')).not.toMatch(/SECRET/)
})

test('garbage is collected after two weeks and only when unused', async () => {
  let t = Date.now()
  const r = new MemoryRemote()
  const [a] = (await fleet(1, r, () => t)) as [Dev]
  await a.v.create('n.md', 'v1')
  await a.s.sync()
  await a.v.write('n.md', 'draft')
  await a.s.sync()
  await a.v.write('n.md', 'v2') // within ten minutes of v1, so the draft leaves history
  await a.s.sync()
  const objects = () => [...r.files.keys()].filter((k) => k.startsWith('objects/')).length
  const reopen = async () => {
    await a.s.stop()
    a.s = attach(a.v, r).s
    await a.s.sync()
  }
  await reopen()
  const before = objects()
  t += 15 * 86_400_000
  await reopen()
  expect(objects()).toBeLessThan(before)
  expect((await a.v.readText('n.md')).text).toBe('v2')
})

test('a second copy using the same identity is caught', async () => {
  const r = new MemoryRemote()
  const [a] = (await fleet(1, r)) as [Dev]
  await a.v.create('n.md', 'x')
  await a.s.sync()
  const dir = await tmp()
  await rm(dir, { recursive: true })
  await cp(a.v.folder.root, dir, { recursive: true })
  const clone = attach(await Vault.open(dir, PASSWORD, device('d0')), r)
  await clone.s.sync()
  await clone.v.write('n.md', 'from clone')
  await clone.s.sync()
  await expect(a.s.sync()).rejects.toThrow('identity')
})

test('a copied vault folder opens with a new identity and all its notes', async () => {
  const v = await Vault.create(await tmp(), PASSWORD, device('a'), FAST)
  await v.create('n.md', 'x')
  const dir = await tmp()
  await cp(v.folder.root, dir, { recursive: true })
  const w = await Vault.open(dir, PASSWORD, device('b'))
  expect(await contents(w)).toEqual({ 'n.md': 'x' })
  expect(await readdir(path.join(dir, 'devices'))).toHaveLength(2)
  expect((await allBytes(dir)).length).toBeGreaterThan(3)
})
