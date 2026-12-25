import type { ServerResponse } from 'node:http'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { getDefaultAutoSelectFamilyAttemptTimeout } from 'node:net'
import path from 'node:path'
import { afterAll, expect, test, vi } from 'vitest'
import { S3, Unreachable } from '../src/core/s3.ts'
import { Syncer } from '../src/core/sync.ts'
import { Vault } from '../src/core/vault.ts'
import { Config } from '../src/main/config.ts'
import { Session } from '../src/main/session.ts'
import type { SyncStatus } from '../src/shared/types.ts'
import { WORKSPACE_PATH } from '../src/shared/types.ts'
import { attach } from './fleet.ts'
import { cleanup, device, FAST, MemoryRemote, PASSWORD, tmp } from './helpers.ts'

const servers: ReturnType<typeof createServer>[] = []
afterAll(async () => {
  for (const s of servers) {
    s.closeAllConnections()
    s.close()
  }
  await cleanup()
})

/** A small S3 server. `trouble` may deal with a request itself, by returning true. */
async function serve(files: MemoryRemote, trouble: (key: string, res: ServerResponse, method: string) => boolean) {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://x')
    const key = decodeURIComponent(url.pathname).replace(/^\/b\/?/, '')
    const body: Buffer[] = []
    for await (const x of req) body.push(x)
    if (trouble(key, res, req.method!)) return
    if (req.method === 'PUT') res.setHeader('etag', (await files.put(key, Buffer.concat(body))).etag)
    else if (req.method === 'DELETE') await files.delete(key)
    else if (url.searchParams.has('list-type')) {
      const all = await files.list(url.searchParams.get('prefix')!)
      const items = all.map(
        (f) => `<Contents><Key>${f.key}</Key><ETag>${f.etag}</ETag><Size>${f.size}</Size></Contents>`,
      )
      return res.end(`<ListBucketResult>${items.join('')}</ListBucketResult>`)
    } else {
      const got = await files.get(key)
      if (!got) res.statusCode = 404
      else res.setHeader('etag', got.etag)
      return res.end(got?.data)
    }
    res.end()
  })
  servers.push(server)
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return { endpoint, region: 'us-east-1', bucket: 'b', prefix: '', accessKeyId: 'k', secretAccessKey: 's' }
}

test('a request survives dropped connections, and a download cut off half way', async () => {
  const r = new MemoryRemote()
  await r.put('a', new Uint8Array(1000).fill(7))
  let n = 0
  const cfg = await serve(r, (_, res) => {
    if (++n === 1) res.destroy()
    if (n === 2) {
      res.setHeader('content-length', 1000)
      res.write(new Uint8Array(400), () => res.destroy())
    }
    return n < 3
  })
  expect((await new S3(cfg).get('a'))?.data).toEqual(new Uint8Array(1000).fill(7))
  expect(n).toBe(3)
  expect(getDefaultAutoSelectFamilyAttemptTimeout()).toBeGreaterThan(2000)
})

test('trouble with the keys is reported at once, and stopping doesn’t wait', async () => {
  let n = 0
  const cfg = await serve(new MemoryRemote(), (key, res) => {
    n++
    if (key === 'slow') res.destroy()
    else {
      res.statusCode = 403
      res.end('<Error><Code>InvalidAccessKeyId</Code></Error>')
    }
    return true
  })
  const e = await new S3(cfg).get('a').catch((e) => e)
  expect(e.message).toContain('access key')
  expect(e).not.toBeInstanceOf(Unreachable)
  expect(n).toBe(1)
  const abort = new AbortController()
  const t = Date.now()
  setTimeout(() => abort.abort(), 100)
  await expect(new S3(cfg, abort.signal).get('slow')).rejects.toThrow('Sync stopped')
  expect(Date.now() - t).toBeLessThan(900)
})

test('a short outage stays quiet, a long one is mentioned, and real problems show at once', async () => {
  const r = new MemoryRemote()
  const v = await Vault.create(await tmp(), PASSWORD, device('a'), FAST)
  const s = new Syncer(v, r, { pollMs: 0 })
  const seen: SyncStatus[] = []
  s.on('status', (x) => seen.push(x))
  await s.sync()
  const list = r.list.bind(r)
  let fail: Error | null = new Unreachable('Can’t reach it.')
  r.list = async (p) => {
    if (fail) throw fail
    return list(p)
  }
  await v.create('n.md', 'x')
  const now = vi.spyOn(Date, 'now')
  try {
    const t = performance.timeOrigin + performance.now()
    now.mockImplementation(() => t)
    for (let i = 0; i < 3; i++) await s.sync().catch(() => {})
    expect(s.status).toMatchObject({ state: 'idle', error: null, pending: true })
    now.mockImplementation(() => t + 61_000)
    seen.length = 0
    await s.sync().catch(() => {})
    expect(seen.map((x) => x.state)).toEqual(['offline'])
    expect(s.status.error).toContain('reach')
  } finally {
    now.mockRestore()
  }
  fail = null
  await s.sync()
  expect(s.status).toMatchObject({ state: 'idle', error: null, pending: false })
  // Someone who asks is told right away.
  fail = new Unreachable('Can’t reach it.')
  await s.sync(true).catch(() => {})
  expect(s.status.state).toBe('offline')
  fail = new Error('The access key isn’t recognized.')
  await s.sync().catch(() => {})
  expect(s.status.state).toBe('error')
})

test('saving doesn’t put off the next try', async () => {
  const v = await Vault.create(await tmp(), PASSWORD, device('a'), FAST)
  let tries = 0
  const r = new MemoryRemote()
  r.get = async () => {
    tries++
    throw new Unreachable('Can’t reach it.')
  }
  const s = new Syncer(v, r)
  await s.sync().catch(() => {})
  for (let i = 0; i < 12; i++) {
    await v.write('n.md', `${i}`)
    await new Promise((r) => setTimeout(r, 500))
  }
  await s.stop()
  expect(tries).toBe(2)
}, 10_000)

test('the open note alone doesn’t start a sync, but still counts as unsent', async () => {
  const r = new MemoryRemote()
  const v = await Vault.create(await tmp(), PASSWORD, device('a'), FAST)
  const s = new Syncer(v, r)
  await v.create('n.md', 'x')
  await s.sync()
  expect(s.unsent()).toBe(false)
  const n = r.puts.length
  const seen: string[] = []
  s.on('status', (x) => seen.push(x.state))
  await v.write(WORKSPACE_PATH, '{"last":"n.md"}')
  s.wake() // too soon after the last one
  expect(seen).toEqual([])
  expect([s.unsent(), s.status.pending, r.puts.length]).toEqual([true, false, n])
  // The next look takes it along without a word.
  await s.sync()
  expect([r.puts.length, s.unsent()]).toEqual([n + 2, false])
  expect(seen).toEqual(['idle'])
  await s.stop()
})

test('steady writing is uploaded without waiting for a pause', async () => {
  const r = new MemoryRemote()
  const v = await Vault.create(await tmp(), PASSWORD, device('a'), FAST)
  const s = new Syncer(v, r)
  await s.sync()
  const n = r.puts.length
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  try {
    let waited = 0
    for (; r.puts.length === n && waited < 200; waited += 5) {
      await v.write('n.md', `${waited}`)
      await vi.advanceTimersByTimeAsync(5000)
      for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r))
    }
    expect(waited).toBeGreaterThan(50)
    expect(waited).toBeLessThan(80)
  } finally {
    vi.useRealTimers()
    await s.stop()
  }
})

test('setting up from a bucket carries on after losing the connection', async () => {
  const r = new MemoryRemote()
  const a = attach(await Vault.create(await tmp(), PASSWORD, device('a'), FAST), r)
  for (let i = 0; i < 60; i++) await a.v.create(`${i}.md`, `note ${i}`)
  await a.s.sync()

  const fetched = new Map<string, number>()
  let down = 0
  const cfg = await serve(r, (key, res, method) => {
    if (method === 'GET' && key.startsWith('objects/')) {
      if (fetched.size === 30 && !down) down = Date.now()
      if (!down || Date.now() - down > 8000) fetched.set(key, (fetched.get(key) ?? 0) + 1)
    }
    if (!down || Date.now() - down > 8000) return false
    res.destroy()
    return true
  })
  const home = await tmp()
  const s = await Session.clone(path.join(home, 'v'), PASSWORD, cfg, new Config(path.join(home, 'c.json')), () => {})
  expect(down).toBeGreaterThan(0)
  expect(s.vault.paths().filter((p) => !p.startsWith('.'))).toHaveLength(60)
  // Nothing was downloaded twice, and it's one device, not two.
  expect([...fetched.values()].filter((n) => n > 1)).toEqual([])
  expect(await r.list('devices/')).toHaveLength(2)
  await s.close(false)
}, 40_000)

test('a setup that fails for good leaves no device behind', async () => {
  const r = new MemoryRemote()
  const a = attach(await Vault.create(await tmp(), PASSWORD, device('a'), FAST), r)
  await a.v.create('n.md', 'x')
  await a.s.sync()
  const cfg = await serve(r, (key, res) => {
    if (!key.startsWith('objects/')) return false
    res.statusCode = 403
    res.end('<Error><Code>AccessDenied</Code></Error>')
    return true
  })
  const home = await tmp()
  const config = new Config(path.join(home, 'c.json'))
  await expect(Session.clone(path.join(home, 'v'), PASSWORD, cfg, config, () => {})).rejects.toThrow('allowed')
  expect(await r.list('devices/')).toHaveLength(1)
  expect(config.data.vaults).toEqual([])
})
