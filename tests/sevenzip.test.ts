import { execFile, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readdir, readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterAll, expect, test } from 'vitest'
import { asItems, gather } from '../src/core/export.ts'
import type { Item } from '../src/core/sevenzip.ts'
import { write7z } from '../src/core/sevenzip.ts'
import { Vault } from '../src/core/vault.ts'
import { cleanup, device, FAST, PASSWORD, tmp } from './helpers.ts'

afterAll(cleanup)
const run = promisify(execFile)
const PW = 'pässword 日本 "quoted" 🔑'
const no7z = !!spawnSync('7z').error
const item = (p: string, data: Uint8Array | string, time = 1e12): Item => ({
  path: p,
  time,
  read: async () => Buffer.from(data as string),
})

test.skipIf(no7z)('7-Zip restores a vault exactly', async () => {
  const v = await Vault.create(path.join(await tmp(), 'My vault'), PASSWORD, device('a'), FAST)
  const big = randomBytes(3_000_000)
  const time = Date.UTC(2020, 1, 29, 12)
  const files: Record<string, Uint8Array> = {
    'Idea.md': Buffer.from('see [[Zoë]] ![[pic.png]]\r\nline'),
    'a/b/c/Zoë & 日記.md': Buffer.from('deep'),
    'a/empty.md': Buffer.alloc(0),
    'a/not-utf8.md': Buffer.from([0xef, 0xbb, 0xbf, 0x68, 0xff, 0xfe]),
    'pic.png': big,
    'one.bin': Buffer.from([0]),
  }
  await v.addMany(Object.entries(files).map(([p, data]) => ({ path: p, data, time })))
  await v.write('nothing/here/.keep', '')
  await v.write('.graphite/sync.json', '{"secretAccessKey":"SECRET"}')
  const scope = { kind: 'vault' } as const
  const dir = await tmp()
  const file = path.join(dir, 'x.7z')
  await write7z(file, PW, asItems(await gather(v, scope), v, scope))
  expect(await readdir(dir)).toEqual(['x.7z'])

  // Only long strings: short ones turn up in random data by chance.
  const raw = await readFile(file)
  for (const enc of ['latin1', 'utf16le', 'utf8'] as const)
    expect(raw.toString(enc)).not.toMatch(/Idea\.md|empty\.md|not-utf8|My vault|see \[\[/)
  expect((await run('7z', ['t', `-p${PW}`, file])).stdout).toContain('Everything is Ok')
  const out = await tmp()
  await run('7z', ['x', `-p${PW}`, `-o${out}`, file])
  const got = (await readdir(path.join(out, 'My vault'), { recursive: true })).sort()
  expect(got).toEqual([...Object.keys(files), 'a', 'a/b', 'a/b/c', 'nothing', 'nothing/here'].sort())
  for (const [p, data] of Object.entries(files))
    expect(Buffer.compare(await readFile(path.join(out, 'My vault', p)), data), p).toBe(0)
  const info = await stat(path.join(out, 'My vault/Idea.md'))
  expect(info.mtimeMs).toBe(time)
  expect(info.mode & 0o777).toBe(0o600)
  await expect(run('7z', ['l', '-pwrong password', file])).rejects.toThrow()

  // One folder only.
  const some = { kind: 'folder', path: 'a' } as const
  expect(asItems(await gather(v, some), v, some).map((i) => i.path)).toEqual([
    'a/a/b/c/Zoë & 日記.md',
    'a/a/empty.md',
    'a/a/not-utf8.md',
  ])
  await v.close()
})

test.skipIf(no7z)('works at the sizes where the format changes shape', async () => {
  const dir = await tmp()
  const sizes = [1, 15, 16, 17, 127, 128, 16383, 16384, 2097151, 2097152]
  const items = sizes.map((n) => item(`${n}.bin`, randomBytes(n)))
  for (let i = 0; i < 300; i++) items.push(item(`many/${i}.md`, i % 7 ? `note ${i}` : ''))
  const cases: Item[][] = [items, [item('empty.md', '')], [item('one.md', 'x')], [{ path: 'dir', time: 0, read: null }]]
  await Promise.all(
    cases.map(async (c, i) => {
      const file = path.join(dir, `${i}.7z`)
      await write7z(file, 'password', c)
      expect((await run('7z', ['t', '-ppassword', file])).stdout).toContain('Everything is Ok')
      expect((await run('7z', ['l', '-ba', '-ppassword', file])).stdout.trim().split('\n')).toHaveLength(c.length)
    }),
  )
})

test.skipIf(no7z)('damage to one file leaves the others readable', async () => {
  const dir = await tmp()
  const file = path.join(dir, 'x.7z')
  await write7z(file, 'password', [item('a.bin', randomBytes(5000)), item('b.md', 'still fine')])
  const raw = await readFile(file)
  raw[1000]! ^= 1
  await writeFile(file, raw)
  expect((await run('7z', ['x', '-so', '-ppassword', file, 'b.md'])).stdout).toBe('still fine')
  await expect(run('7z', ['t', '-ppassword', file])).rejects.toThrow()
})

test('a failed export keeps the old archive and leaves nothing behind', async () => {
  const dir = await tmp()
  const file = path.join(dir, 'x.7z')
  await writeFile(file, 'old')
  const bad: Item = {
    path: 'b',
    time: 0,
    read: async () => {
      throw new Error('unreadable')
    },
  }
  await expect(write7z(file, 'password', [item('a', 'x'), bad])).rejects.toThrow('unreadable')
  expect(await readdir(dir)).toEqual(['x.7z'])
  expect(await readFile(file, 'utf8')).toBe('old')
})
