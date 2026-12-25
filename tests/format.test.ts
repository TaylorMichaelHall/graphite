import { readFile, rm, utimes, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterAll, expect, test } from 'vitest'
import * as c from '../src/core/crypto.ts'
import { deviceKey, Folder, objectKey } from '../src/core/store.ts'
import { Vault } from '../src/core/vault.ts'
import type { Dev } from './fleet.ts'
import { attach, fleet, settle } from './fleet.ts'
import { cleanup, contents, device, FAST, MemoryRemote, PASSWORD, tmp } from './helpers.ts'

afterAll(cleanup)

const KB = 1024
const id = (n: string) => device(n).deviceId
/** Text that gzip can't make much of. */
const noise = (n: number) => Buffer.from(c.randomId(n)).toString()
const many = (n: number, from = 0) =>
  Array.from({ length: n }, (_, i) => ({ path: `${from + i}.md`, data: Buffer.from(`note ${from + i}`) }))
const last = (r: MemoryRemote, n: string) => r.files.get(deviceKey(id(n)))!.data

/** Rewrites a vault the way 0.2 did: one device file with everything in it, and nothing compressed. */
async function asVersion1(v: Vault) {
  const dir = v.folder.root
  const keys = c.openHeader(v.header, PASSWORD)
  const m = await v.withIndex(await v.decodeManifest(v.deviceId, await v.folder.read(deviceKey(v.deviceId))))
  for (const b of Vault.refs(m.files)) {
    const box = await v.folder.read(objectKey(b))
    if (box[4] !== c.KIND_PACKED) continue
    const e = [...m.files].find(([, e]) => e.b === b)
    const data = e ? await v.readBytes(e[0]) : Buffer.from(await v.versionText(b))
    await v.folder.write(objectKey(b), c.seal(c.KIND_OBJECT, b, data, keys))
  }
  const { index, peers: _, ...rest } = m
  const json = JSON.stringify({ ...rest, version: 1, files: [...m.files], gc: {} })
  await v.close()
  await writeFile(path.join(dir, deviceKey(m.device)), c.seal(c.KIND_DEVICE, m.device, gzipSync(json), keys))
  if (index) await rm(path.join(dir, objectKey(index)))
  return dir
}

test('a big vault sends only what changed, and others download only that', async () => {
  const r = new MemoryRemote()
  const a = attach(await Vault.create(await tmp(), PASSWORD, device('a'), FAST), r)
  const dir = await tmp()
  await writeFile(path.join(dir, 'vault.json'), await a.v.folder.read('vault.json'))
  const b = attach(await Vault.open(dir, PASSWORD, device('b')), r)
  await a.v.addMany(many(1500))
  await settle([a, b])

  const { index } = await a.v.snapshot()
  expect(r.files.get(objectKey(index!))!.data.length).toBeGreaterThan(50 * KB)
  let up = 0
  let down = 0
  const { put, get } = r
  r.put = (k, d) => {
    up += d.length
    return put.call(r, k, d)
  }
  r.get = async (k) => {
    const got = await get.call(r, k)
    down += got?.data.length ?? 0
    return got
  }
  for (let i = 0; i < 5; i++) {
    await a.v.write('7.md', `edit ${i}`)
    await a.s.sync()
    await b.s.sync()
  }
  expect((await b.v.readText('7.md')).text).toBe('edit 4')
  expect(up).toBeLessThan(15 * KB)
  expect(down).toBeLessThan(15 * KB)

  // Another session doesn't fetch the index again either.
  await b.s.stop()
  await b.v.close()
  const again = attach(await Vault.open(dir, PASSWORD, device('b')), r)
  down = 0
  await again.s.sync()
  expect(down).toBeLessThan(15 * KB)
})

test('a small vault needs no index, and a new one starts when the changes add up', async () => {
  const v = await Vault.create(await tmp(), PASSWORD, device('a'), FAST)
  await v.addMany(many(50))
  expect((await v.snapshot()).index).toBeNull()
  const seen = new Set<string | null>()
  for (let i = 1; i <= 30; i++) {
    await v.addMany(many(100, i * 100))
    const s = await v.snapshot()
    seen.add(s.index)
    expect(s.manifest.length).toBeLessThanOrEqual(32 * KB)
  }
  expect(seen.size).toBeGreaterThan(2)
  expect(seen.size).toBeLessThan(8)
  const was = await contents(v)
  await v.close()
  const again = await Vault.open(v.folder.root, PASSWORD, device('a'))
  expect(await contents(again)).toEqual(was)
  expect(Object.keys(was)).toHaveLength(3050)
})

test('text is compressed, and what can’t shrink is stored as it is', async () => {
  const v = await Vault.create(await tmp(), PASSWORD, device('a'), FAST)
  const prose = 'The quick brown fox jumps over the lazy dog. '.repeat(3000)
  const files = { 'long.md': prose, 'tiny.md': 'x', 'empty.md': '' }
  for (const [p, t] of Object.entries(files)) await v.create(p, t)
  const picture = Buffer.concat(Array.from({ length: 5 }, () => Buffer.from(c.randomId(30_000), 'hex')))
  await v.create('p.png', picture)
  const box = async (p: string) => v.folder.read(objectKey(v.list().find((f) => f.path === p)!.blob))
  expect((await box('long.md')).length).toBeLessThan(prose.length / 10)
  expect((await box('p.png')).length).toBe(picture.length + 45)
  expect((await box('tiny.md')).length).toBe(1 + 45)
  expect(v.list().find((f) => f.path === 'long.md')!.size).toBe(prose.length)
  await v.close()
  const again = await Vault.open(v.folder.root, PASSWORD, device('a'))
  expect(await contents(again)).toMatchObject(files)
  expect(Buffer.from(await again.readBytes('p.png')).equals(picture)).toBe(true)
})

test('a vault from an earlier version opens, keeps its history and syncs', async () => {
  const r = new MemoryRemote()
  const v = await Vault.create(await tmp(), PASSWORD, device('a'), FAST)
  await v.addMany(many(1200))
  await v.write('5.md', 'a longer body, a longer body, a longer body')
  await v.remove(['6.md'])
  const was = await contents(v)
  const history = v.history('5.md')
  const dir = await asVersion1(v)

  const w = await Vault.open(dir, PASSWORD, device('a'))
  expect(await contents(w)).toEqual(was)
  expect(w.history('5.md')).toEqual(history)
  expect(w.deleted().map((d) => d.path)).toEqual(['6.md'])
  const a = attach(w, r)
  await a.s.sync() // before anything has been saved in the new format
  await w.write('5.md', 'new')
  expect((await w.snapshot()).manifest.length).toBeLessThan(2 * KB)
  const fresh = await tmp()
  await writeFile(path.join(fresh, 'vault.json'), await w.folder.read('vault.json'))
  const b = attach(await Vault.open(fresh, PASSWORD, device('b')), r)
  expect(await settle([a, b])).toEqual({ ...was, '5.md': 'new' })
})

test('a device still on the earlier version is merged, and what it needs is kept', async () => {
  let t = Date.now()
  const now = () => (t += 1000)
  const r = new MemoryRemote()
  const [a, b] = (await fleet(2, r, now)) as [Dev, Dev]
  await a.v.create('n.md', 'one\ntwo\nthree')
  await settle([a, b])
  await b.s.stop()
  await b.v.write('n.md', 'one\ntwo\nTHREE')
  await b.v.create('b.md', 'from the old one')
  // Upload what the earlier version would have.
  const dir = await asVersion1(b.v)
  const old = await Vault.open(dir, PASSWORD, device('d1', now))
  for (const o of await old.folder.list('objects')) await r.put(o.key, await old.folder.read(o.key))
  await r.put(deviceKey(old.deviceId), await old.folder.read(deviceKey(old.deviceId)))

  await a.v.write('n.md', 'ONE\ntwo\nthree')
  await a.s.sync()
  expect(await contents(a.v)).toEqual({ 'n.md': 'ONE\ntwo\nTHREE', 'b.md': 'from the old one' })
  // Weeks later it still hasn't been updated. Nothing it refers to is gone.
  for (let i = 0; i < 2; i++) {
    t += 20 * 86_400_000
    await a.s.stop()
    a.s = attach(a.v, r).s
    await a.s.sync()
  }
  const m = await old.decodeManifest(old.deviceId, last(r, 'd1'))
  for (const o of Vault.refs(m.files)) expect(r.files.has(objectKey(o))).toBe(true)
  // Once updated, it catches up.
  expect(await settle([a, attach(old, r)])).toEqual(await contents(a.v))
})

test('losing the connection around a new index leaves others with the old list or the new one', async () => {
  const r = new MemoryRemote()
  const [a, b] = (await fleet(2, r)) as [Dev, Dev]
  await a.v.addMany(many(40))
  await settle([a, b])
  const { index } = await a.v.snapshot()
  await a.v.addMany(many(40, 40))
  const next = (await a.v.snapshot()).index!
  expect(next).not.toBe(index)
  const put = r.put.bind(r)
  for (const cut of [objectKey(next), deviceKey(a.v.deviceId)]) {
    r.put = async (k, d) => {
      if (k === cut) throw new Error('power cut')
      return put(k, d)
    }
    await expect(a.s.sync()).rejects.toThrow('power cut')
    await b.s.sync()
    expect(b.v.paths()).toHaveLength(40)
  }
  r.put = put
  // A download that fails is tried again.
  const get = r.get.bind(r)
  await a.s.sync()
  r.get = async (k) => {
    if (k === objectKey(next)) throw new Error('power cut')
    return get(k)
  }
  await expect(b.s.sync()).rejects.toThrow('power cut')
  expect(b.v.paths()).toHaveLength(40)
  r.get = get
  expect(Object.keys(await settle([a, b]))).toHaveLength(80)
})

test('indexes in use survive cleaning up, and old ones go', async () => {
  let t = Date.now()
  const r = new MemoryRemote()
  const [a, b] = (await fleet(2, r, () => (t += 1000))) as [Dev, Dev]
  const old = new Set<string>()
  for (let i = 0; i < 5; i++) {
    await a.v.addMany(many(30, i * 30))
    await settle([a, b])
    old.add((await a.v.snapshot()).index!)
  }
  expect(old.size).toBeGreaterThan(3)
  for (let i = 0; i < 2; i++) {
    t += 15 * 86_400_000
    await a.s.stop()
    a.s = attach(a.v, r).s
    await a.s.sync()
  }
  const used = [a, b].map(async (d) => (await d.v.snapshot()).index!)
  for (const x of await Promise.all(used)) {
    expect(r.files.has(objectKey(x))).toBe(true)
    old.delete(x)
  }
  for (const x of old) expect(r.files.has(objectKey(x))).toBe(false)

  // On disk they go when the vault is next opened, except the other device's current one.
  const theirs = (await a.v.snapshot()).index!
  const root = b.v.folder.root
  await b.s.stop()
  await b.v.close()
  for (const f of await b.v.folder.list('objects')) await utimes(path.join(root, f.key), 1, 1)
  const again = await Vault.open(root, PASSWORD, device('d1'))
  expect(await again.folder.has(objectKey(theirs))).toBe(true)
  for (const x of old) expect(await again.folder.has(objectKey(x))).toBe(false)
  expect(await contents(again)).toEqual(await contents(a.v))
})

test('a damaged copy of another device’s index is downloaded again', async () => {
  const r = new MemoryRemote()
  const [a, b] = (await fleet(2, r)) as [Dev, Dev]
  await a.v.addMany(many(40))
  await settle([a, b])
  const file = path.join(b.v.folder.root, objectKey((await a.v.snapshot()).index!))
  const good = await readFile(file)
  await writeFile(file, good.subarray(0, 60))
  await attach(b.v, r).s.sync()
  expect((await readFile(file)).equals(good)).toBe(true)
})

test('a backup made while saving can be opened', async () => {
  const v = await Vault.create(await tmp(), PASSWORD, { ...device('a'), changesLimit: 400 }, FAST)
  await v.addMany(many(60))
  const saving = (async () => {
    for (let i = 0; i < 30; i++) await v.create(`new ${i}.md`, noise(50))
  })()
  const copies = []
  for (let i = 0; i < 6; i++) {
    copies.push(await v.copy())
    await new Promise((r) => setTimeout(r, 5))
  }
  await saving
  for (const files of copies) {
    const dir = await tmp()
    for (const [k, d] of files) await new Folder(dir).write(k, d)
    const again = await Vault.open(dir, PASSWORD, device('b'))
    expect(Object.keys(await contents(again)).length).toBeGreaterThanOrEqual(60)
    await again.close()
  }
})

test('a first sync that had to start over doesn’t take what others use for garbage', async () => {
  let t = Date.now()
  const r = new MemoryRemote()
  const [a, b] = (await fleet(2, r, () => (t += 1000))) as [Dev, Dev]
  await a.v.create('mine.md', 'x') // so their indexes differ
  await b.v.addMany(many(40))
  await b.s.sync()
  const list = r.list.bind(r)
  for (let i = 0; i < 2; i++) {
    a.s = attach(a.v, r).s
    r.list = async (p) => {
      if (p === 'objects/') throw new Error('network down')
      return list(p)
    }
    await expect(a.s.sync()).rejects.toThrow('network down')
    r.list = list
    await a.s.sync()
    t += 20 * 86_400_000
  }
  const s = await b.v.snapshot()
  for (const x of s.refs) expect(r.files.has(objectKey(x))).toBe(true)
})
