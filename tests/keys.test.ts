import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterAll, expect, test } from 'vitest'
import * as c from '../src/core/crypto.ts'
import { deviceKey, HEADER_KEY, NEXT_HEADER_KEY, objectKey } from '../src/core/store.ts'
import { Syncer } from '../src/core/sync.ts'
import { Vault } from '../src/core/vault.ts'
import type { Dev } from './fleet.ts'
import { attach, fleet, settle } from './fleet.ts'
import { cleanup, contents, device, FAST, MemoryRemote, PASSWORD, tmp } from './helpers.ts'

afterAll(cleanup)

const json = (h: c.VaultHeader) => JSON.stringify(h, null, 2) + '\n'
const bytes = (s: string) => new TextEncoder().encode(s)

/** Replaces a closed or open vault's key by hand, and opens it again. */
async function replace(v: Vault, password: string) {
  const { header } = c.replaceKey(v.header, c.openHeader(v.header, PASSWORD), password)
  await v.close()
  await v.folder.write(HEADER_KEY, json(header))
  return Vault.open(v.folder.root, password, { deviceId: v.deviceId, deviceName: v.deviceName })
}
const quick = (d: Dev, r: MemoryRemote) => new Syncer(d.v, r, { pollMs: 0, keyWaitMs: 50 })
const inBucket = (r: MemoryRemote) => JSON.parse(new TextDecoder().decode(r.files.get(HEADER_KEY)!.data))
const reopen = async (d: Dev, r: MemoryRemote, password: string) => {
  await d.s.stop()
  await d.v.close()
  return attach(await Vault.open(d.v.folder.root, password, device(d.v.deviceName)), r)
}

test('sizes are rounded up, by little', () => {
  let last = 0
  for (let n = 0; n < 300_000; n = Math.ceil(n * 1.01) + 1) {
    const p = c.paddedSize(n)
    expect(p).toBeGreaterThanOrEqual(Math.max(n, last))
    if (n > 256) expect(p / n).toBeLessThan(1.12)
    last = p
  }
  expect(new Set(Array.from({ length: 1000 }, (_, i) => c.paddedSize(100_000 + i))).size).toBeLessThan(3)
  expect(c.paddedSize(5_000_000_000)).toBeGreaterThanOrEqual(5_000_000_000)
})

test('whatever the content ends with, it comes back the same', async () => {
  await c.ready()
  const { keys } = c.createHeader(PASSWORD, FAST)
  for (const data of [[], [0], [0x80], [0x80, 0, 0], Array(255).fill(0), Array(254).fill(0x80), Array(5000).fill(0)])
    for (const packed of [true, false]) {
      const got = c.open(c.KIND_OBJECT, 'x', c.seal(c.KIND_OBJECT, 'x', Uint8Array.from(data), packed, keys), keys)
      expect([...got.data]).toEqual(data)
      expect(got.packed).toBe(packed)
    }
})

test('files from other versions: earlier ones open, later ones ask for an update', async () => {
  await c.ready()
  const { keys } = c.createHeader(PASSWORD, FAST)
  const data = bytes('hello')
  const open = (kind: number, box: Uint8Array) => c.open(kind, 'x', box, keys)
  expect(open(1, c.sealV1(1, 'x', data, keys[0]))).toMatchObject({ data, packed: false })
  expect(open(1, c.sealV1(c.KIND_PACKED, 'x', gzipSync(data), keys[0])).packed).toBe(true)
  expect(open(2, c.sealV1(2, 'x', gzipSync(data), keys[0])).packed).toBe(true)

  const good = c.seal(1, 'x', data, false, keys)
  const change = (at: number, to: number) => {
    const b = good.slice()
    b[at] = to
    return b
  }
  expect(() => open(1, change(3, 0x33))).toThrow('Update Graphite') // GPH3
  expect(() => open(1, change(4, 9))).toThrow('Update Graphite')
  expect(() => open(1, c.sealV1(9, 'x', data, keys[0]))).toThrow('Update Graphite')
  expect(() => open(1, change(0, 0))).toThrow('damaged')
  expect(() => open(1, change(4, 2))).toThrow('damaged')
  expect(() => open(1, change(60, good[60]! ^ 1))).toThrow('altered')
  expect(() => open(1, change(6, good[6]! ^ 1))).toThrow(c.UnknownKey)
})

test('with a replaced key, earlier writing opens and the old key can’t read what’s new', async () => {
  const v = await Vault.create(await tmp(), PASSWORD, device('a'), FAST)
  await v.create('old.md', 'before')
  const [oldKey] = c.openHeader(v.header, PASSWORD)
  let w = await replace(v, 'new')
  await w.create('new.md', 'after')
  await w.write('old.md', 'before, edited')
  expect(await w.versionText(w.history('old.md')[1]!.blob!)).toBe('before')
  const fresh = await w.folder.read(objectKey(w.list().find((f) => f.path === 'new.md')!.blob))
  expect(() => c.open(1, 'x', fresh, [oldKey])).toThrow(c.UnknownKey)
  expect(() => c.open(2, w.deviceId, new Uint8Array(0), [oldKey])).toThrow('damaged')
  const list = await w.folder.read(deviceKey(w.deviceId))
  expect(() => c.open(2, w.deviceId, list, [oldKey])).toThrow(c.UnknownKey)

  // The password can change, and the key be replaced, any number of times.
  await w.changePassword('new', PASSWORD)
  w = await replace(w, 'third')
  expect(c.openHeader(w.header, 'third')).toHaveLength(3)
  expect(await contents(w)).toEqual({ 'new.md': 'after', 'old.md': 'before, edited' })
  await w.close()
  await expect(Vault.open(w.folder.root, PASSWORD, device('a'))).rejects.toThrow('doesn’t open')

  const h = w.header
  for (const bad of [
    { ...h, older: undefined },
    { ...h, version: 1 },
    { ...h, older: { ...h.older!, nonce: h.key.nonce } },
  ]) {
    await writeFile(path.join(w.folder.root, HEADER_KEY), JSON.stringify(bad))
    await expect(Vault.open(w.folder.root, 'third', device('a'))).rejects.toThrow('altered')
  }
})

test('another device follows to the new key once it’s given the password', async () => {
  const r = new MemoryRemote()
  let [a, b] = (await fleet(2, r)) as [Dev, Dev]
  await a.v.create('n.md', 'one')
  await settle([a, b])
  await a.s.stop()
  a = attach(await replace(a.v, 'new'), r)
  await a.v.create('from a.md', 'new key')
  await a.s.sync()

  await b.v.create('from b.md', 'old key')
  // It may notice the files first, but then looks at vault.json right away.
  await expect(b.s.sync()).rejects.toThrow('new key')
  await expect(b.s.sync()).rejects.toThrow('replaced on another device')
  const n = r.puts.length
  await b.v.write('from b.md', 'old key, offline')
  await expect(b.s.sync()).rejects.toThrow('replaced on another device')
  expect(r.puts.length).toBe(n)

  // The old password goes on opening what's here, without sync.
  b = await reopen(b, r, PASSWORD)
  expect(b.v.exists('from b.md')).toBe(true)
  await expect(b.s.sync()).rejects.toThrow('replaced on another device')
  await expect(reopen(b, r, 'wrong')).rejects.toThrow('doesn’t open')

  b = attach(await Vault.open(b.v.folder.root, 'new', device('d1')), r)
  expect(await b.v.folder.has(NEXT_HEADER_KEY)).toBe(false)
  expect(await settle([a, b])).toEqual({ 'n.md': 'one', 'from a.md': 'new key', 'from b.md': 'old key, offline' })
  await b.s.stop()
  await b.v.close()
  await expect(Vault.open(b.v.folder.root, PASSWORD, device('d1'))).rejects.toThrow('doesn’t open')
})

test('replacing the key goes through the bucket, and the others follow', async () => {
  const r = new MemoryRemote()
  let [a, b] = (await fleet(2, r)) as [Dev, Dev]
  a.s = quick(a, r)
  await a.v.create('n.md', 'one')
  await settle([a, b])
  const old = c.openHeader(a.v.header, PASSWORD)
  await expect(a.s.replaceKey('nope', 'new')).rejects.toThrow('doesn’t open')
  await expect(a.s.replaceKey(PASSWORD, PASSWORD)).rejects.toThrow('haven’t used')
  expect(a.v.header.version).toBe(1)

  // Written elsewhere and not seen here yet, and written here while it's happening.
  await b.v.create('b.md', 'from b')
  await b.s.sync()
  const done = a.s.replaceKey(PASSWORD, 'new')
  await a.v.create('during.md', 'typing on')
  await done
  await a.v.write('n.md', 'one, edited')
  await a.s.sync()
  expect(inBucket(r)).toEqual(a.v.header)
  expect(a.v.header.version).toBe(2)
  expect(a.v.exists('b.md')).toBe(true)
  const mine = r.files.get(deviceKey(a.v.deviceId))!.data
  expect(() => c.open(2, a.v.deviceId, mine, old)).toThrow(c.UnknownKey)

  await b.v.create('late.md', 'offline')
  await expect(b.s.sync()).rejects.toThrow('new key')
  await expect(b.s.sync()).rejects.toThrow('replaced on another device')
  // This one is behind, so it can't replace the key as well.
  await expect(b.s.replaceKey(PASSWORD, 'other')).rejects.toThrow('replaced on another device')
  b = await reopen(b, r, 'new')
  a = await reopen(a, r, 'new')
  expect(await settle([a, b])).toEqual({
    'n.md': 'one, edited',
    'b.md': 'from b',
    'during.md': 'typing on',
    'late.md': 'offline',
  })
})

test('without sync, replacing the key only needs the folder', async () => {
  const v = await Vault.create(await tmp(), PASSWORD, device('a'), FAST)
  await v.create('n.md', 'x')
  await v.useKey(await v.prepareKey(PASSWORD, 'new'))
  await v.create('m.md', 'y')
  await v.close()
  await expect(Vault.open(v.folder.root, PASSWORD, device('a'))).rejects.toThrow('doesn’t open')
  expect(await contents(await Vault.open(v.folder.root, 'new', device('a')))).toEqual({ 'm.md': 'y', 'n.md': 'x' })
})

test('two devices replacing the key at once: one wins, and the other can follow', async () => {
  const r = new MemoryRemote()
  let [a, b] = (await fleet(2, r)) as [Dev, Dev]
  a.s = quick(a, r)
  b.s = quick(b, r)
  await a.v.create('n.md', 'x')
  await settle([a, b])
  const got = await Promise.allSettled([a.s.replaceKey(PASSWORD, 'from a'), b.s.replaceKey(PASSWORD, 'from b')])
  expect(got.filter((x) => x.status === 'fulfilled')).toHaveLength(1)
  const password = got[0]!.status === 'fulfilled' ? 'from a' : 'from b'
  await Promise.allSettled([a.s.sync(), b.s.sync()])
  await Promise.allSettled([a.s.sync(), b.s.sync()])
  a = await reopen(a, r, password)
  b = await reopen(b, r, password)
  expect(await settle([a, b])).toEqual({ 'n.md': 'x' })
  expect(a.v.header).toEqual(b.v.header)
})

test('a connection lost while replacing the key never locks anyone out', async () => {
  for (const [lands, answers] of [
    [true, true],
    [true, false],
    [false, true],
    [false, false],
  ]) {
    const r = new MemoryRemote()
    let [a] = (await fleet(1, r)) as [Dev]
    a.s = quick(a, r)
    await a.v.create('n.md', 'x')
    await a.s.sync()
    const { put, get } = r
    r.put = async (k, d) => {
      if (k !== HEADER_KEY) return put.call(r, k, d)
      if (lands) await put.call(r, k, d)
      if (!answers)
        r.get = async () => {
          throw new Error('network down')
        }
      throw new Error('connection reset')
    }
    const result = a.s.replaceKey(PASSWORD, 'new')
    if (lands && answers) await result
    else await expect(result).rejects.toThrow(answers ? 'connection reset' : 'may or may not')
    Object.assign(r, { put, get })

    await a.v.create('m.md', 'y')
    if (lands && !answers) await expect(a.s.sync()).rejects.toThrow('replaced on another device')
    a = await reopen(a, r, lands ? 'new' : PASSWORD)
    await a.s.sync()
    expect(await contents(a.v)).toEqual({ 'm.md': 'y', 'n.md': 'x' })
    expect(inBucket(r)).toEqual(a.v.header)
  }
})

test('a crash while switching keys is finished next time', async () => {
  const v = await Vault.create(await tmp(), PASSWORD, device('a'), FAST)
  await v.create('n.md', 'x')
  const { header } = c.replaceKey(v.header, c.openHeader(v.header, PASSWORD), 'new')
  await v.close()
  for (const k of [HEADER_KEY, NEXT_HEADER_KEY]) await v.folder.write(k, json(header))
  const w = await Vault.open(v.folder.root, 'new', device('a'))
  expect(await contents(w)).toEqual({ 'n.md': 'x' })
  expect(await w.folder.has(NEXT_HEADER_KEY)).toBe(false)
})

test('a made-up new key can’t take over, and an old one is put right', async () => {
  const r = new MemoryRemote()
  let [a] = (await fleet(1, r)) as [Dev]
  await a.v.create('n.md', 'x')
  await a.s.sync()
  // Someone without our key, even one who guessed the password.
  const stranger = c.createHeader(PASSWORD, FAST)
  const { header } = c.replaceKey({ ...stranger.header, id: a.v.header.id }, stranger.keys, PASSWORD)
  await r.put(HEADER_KEY, bytes(json(header)))
  a = await reopen(a, r, PASSWORD)
  await expect(a.s.sync()).rejects.toThrow('replaced on another device')
  const mine = a.v.header
  a = await reopen(a, r, PASSWORD)
  expect(a.v.header).toEqual(mine)
  expect(await contents(a.v)).toEqual({ 'n.md': 'x' })

  // Whoever has the old key can't bring it back, even with a higher revision.
  const old = c.openHeader(a.v.header, PASSWORD)
  let forged = a.v.header
  for (let i = 0; i < 3; i++) forged = c.rewrapHeader(forged, old, 'theirs')
  await a.s.stop()
  a = attach(await replace(a.v, 'new'), r)
  await r.put(HEADER_KEY, bytes(json(forged)))
  await a.s.sync()
  expect(JSON.parse(new TextDecoder().decode(r.files.get(HEADER_KEY)!.data))).toEqual(a.v.header)
})
