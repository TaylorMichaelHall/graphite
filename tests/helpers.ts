import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { Remote } from '../src/core/s3.ts'
import type { Vault } from '../src/core/vault.ts'

export const FAST = { ops: 2, mem: 64 * 1024 * 1024 }
export const PASSWORD = 'correct horse'

const dirs: string[] = []
export async function tmp() {
  const d = await mkdtemp(path.join(tmpdir(), 'graphite-test-'))
  dirs.push(d)
  return d
}
export const cleanup = () => Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))

export const device = (n: string, now?: () => number) => ({ deviceId: n.padStart(8, '0'), deviceName: n, now })

export class MemoryRemote implements Remote {
  files = new Map<string, { data: Uint8Array; etag: string }>()
  puts: string[] = []
  n = 0
  /** Chance that any request fails; half of failed writes still land. */
  flaky = 0
  random = Math.random
  private async net() {
    await new Promise((r) => setImmediate(r))
    if (this.random() < this.flaky) throw new Error('network down')
  }
  async list(prefix: string) {
    await this.net()
    return [...this.files]
      .filter(([k]) => k.startsWith(prefix))
      .map(([key, f]) => ({ key, etag: f.etag, size: f.data.length }))
  }
  async get(key: string) {
    await this.net()
    return this.files.get(key) ?? null
  }
  async put(key: string, data: Uint8Array) {
    const etag = String(++this.n)
    if (this.random() < this.flaky / 2) {
      this.files.set(key, { data: data.slice(), etag })
      throw new Error('connection reset after write')
    }
    await this.net()
    this.puts.push(key)
    this.files.set(key, { data: data.slice(), etag })
    return { etag }
  }
  async delete(key: string) {
    await this.net()
    this.files.delete(key)
  }
}

export function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export async function contents(v: Vault) {
  const out: Record<string, string> = {}
  for (const p of v.paths().sort()) out[p] = Buffer.from(await v.readBytes(p)).toString('utf8')
  return out
}

export async function allBytes(dir: string): Promise<{ name: string; data: Buffer }[]> {
  const out = []
  for (const f of await readdir(dir, { recursive: true, withFileTypes: true }))
    if (f.isFile())
      out.push({ name: path.join(f.parentPath, f.name), data: await readFile(path.join(f.parentPath, f.name)) })
  return out
}
