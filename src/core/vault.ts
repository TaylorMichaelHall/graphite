import { EventEmitter } from 'node:events'
import { promisify } from 'node:util'
import { gunzip, gzip } from 'node:zlib'
import type { DailyNames } from '../shared/daily.ts'
import { dateOfDaily, isoDate } from '../shared/daily.ts'
import { encodePath, LinkResolver, namesIn, parsePathLinks, parseWikiLinks } from '../shared/links.ts'
import { basename, dirname, isHidden, isMarkdown, isMedia, join, normalizePath, titleOf } from '../shared/paths.ts'
import type { SearchFilter } from '../shared/search.ts'
import { fold, locate, parseQuery } from '../shared/search.ts'
import type { FoundTag, TagInfo } from '../shared/tags.ts'
import { countTags, findTags, isTag, tagIn } from '../shared/tags.ts'
import type {
  Backlink,
  DeletedInfo,
  FileInfo,
  SaveResult,
  SearchHit,
  StoredFile,
  UnusedMedia,
  VersionInfo,
} from '../shared/types.ts'
import { SEARCH_LIMIT, WORKSPACE_PATH } from '../shared/types.ts'
import type { OpenTask, TaskGroup } from '../shared/writing.ts'
import * as c from './crypto.ts'
import { mergeJson, mergeText } from './merge.ts'
import { noteStatistics } from './statistics.ts'
import {
  BACKUP_MARK,
  deviceKey,
  deviceOfKey,
  Folder,
  HEADER_KEY,
  NEXT_HEADER_KEY,
  objectKey,
  objectOfKey,
} from './store.ts'
import { openTasks } from './tasks.ts'
import type { Entry, Version, VV } from './versions.ts'
import { bump, commonBases, compare, joinVV, pin, strip, thin, unpurged } from './versions.ts'

const zip = promisify(gzip)
const unzip = promisify(gunzip)
const utf8 = new TextEncoder()
const text = new TextDecoder('utf-8')
const DAY = 86_400_000
/** How big a device file may get, in bytes, before what it lists moves to a new index. */
const CHANGES_LIMIT = 32 * 1024
/** Bigger files are only compressed if their first part shrinks, since pictures don't. */
const SAMPLE = 64 * 1024

/** What one device knows about the vault. Each device only ever writes its own. */
export interface Manifest {
  version: 1 | 2
  device: string
  name: string
  rev: number
  updated: number
  /** Object holding the device's index: its whole list of files, as it was at some point. Null if `files` is everything. */
  index: string | null
  /** Every entry that changed since the index was written. */
  files: Map<string, Entry>
  /** Remote objects nothing refers to, and when that was first noticed. Kept on this device only. */
  gc?: Record<string, number>
  /** The index each other device used last, so it isn't downloaded again. Kept on this device only. */
  peers?: Record<string, string>
}

/** Someone has to type the vault's password again before this device can go on syncing. */
export class KeyReplaced extends Error {
  constructor() {
    super(
      'This vault’s key was replaced on another device. Lock the vault, then unlock it with the new password. If nobody did that, vault.json in the bucket has been altered.',
    )
  }
}

export interface NewKey {
  header: c.VaultHeader
  keys: c.Keyring
}

export const headerJson = (h: c.VaultHeader) => JSON.stringify(h, null, 2) + '\n'

export interface OpenOptions {
  deviceId: string
  deviceName: string
  now?: () => number
  verifyBackup?: boolean
  signal?: AbortSignal
  changesLimit?: number
}

export class Vault extends EventEmitter<{ change: [paths: string[]]; commit: [paths: string[]] }> {
  readonly folder: Folder
  header: c.VaultHeader
  private keys: c.Keyring
  private files = new Map<string, Entry>()
  private rev = 0
  private updated = 0
  private gc: Record<string, number> = {}
  private peers: Record<string, string> = {}
  private index: string | null = null
  /** Paths whose entries may differ from the index. */
  private changed = new Set<string>()
  private changesLimit: number
  /** Decrypted notes, in memory only, keyed by object. */
  private texts = new Map<string, string>()
  private queue: Promise<unknown> = Promise.resolve()
  private closed = false
  private now: () => number
  readonly deviceId: string
  readonly deviceName: string

  private constructor(root: string, header: c.VaultHeader, keys: c.Keyring, o: OpenOptions) {
    super()
    this.folder = new Folder(root)
    this.header = header
    this.keys = keys
    this.deviceId = o.deviceId
    this.deviceName = o.deviceName
    this.now = o.now ?? Date.now
    this.changesLimit = o.changesLimit ?? CHANGES_LIMIT
  }

  static async create(root: string, password: string, o: OpenOptions, cost?: typeof c.DEFAULT_KDF): Promise<Vault> {
    await c.ready()
    const folder = new Folder(root)
    if (await folder.has(HEADER_KEY)) throw new Error('That folder already has a vault in it. Open it instead.')
    const { header, keys } = c.createHeader(password, cost)
    await folder.write(HEADER_KEY, headerJson(header))
    const v = new Vault(root, header, keys, o)
    await v.persist()
    return v
  }

  static async open(root: string, password: string, o: OpenOptions): Promise<Vault> {
    await c.ready()
    const folder = new Folder(root)
    const raw = await folder.read(HEADER_KEY).catch((e: NodeJS.ErrnoException) => {
      throw e.code === 'ENOENT' ? new Error('There’s no vault in that folder.') : e
    })
    const mine = c.parseHeader(raw.toString('utf8'))
    const next = await Vault.takeNewKey(folder, mine, password)
    const v = new Vault(root, next?.header ?? mine, next?.keys ?? c.openHeader(mine, password), o)
    try {
      await v.load(o.verifyBackup, o.signal)
    } catch (e) {
      await v.close()
      throw e
    }
    return v
  }

  /** Switches to the key another device replaced ours with, if this is its password. */
  private static async takeNewKey(folder: Folder, mine: c.VaultHeader, password: string) {
    const raw = await folder.read(NEXT_HEADER_KEY).catch(() => null)
    if (!raw) return null
    let header: c.VaultHeader
    let keys: c.Keyring
    try {
      header = c.parseHeader(raw.toString('utf8'))
      keys = c.openHeader(header, password)
    } catch {
      return null // The old password still opens what's here.
    }
    // Without the key our files need, it's no use.
    if (header.id !== mine.id || !keys.some((k) => c.verifyHeader(mine, k))) {
      c.wipe(keys)
      return null
    }
    // If the current key made ours, we switched before, and only this file was left behind.
    const done = c.verifyHeader(mine, keys[0])
    if (!done) await folder.write(HEADER_KEY, raw)
    await folder.remove(NEXT_HEADER_KEY)
    if (!done) return { header, keys }
    c.wipe(keys)
    return null
  }

  private async load(verifyBackup = false, signal?: AbortSignal) {
    const manifests: Manifest[] = []
    for (const f of await this.folder.list('devices')) {
      const id = deviceOfKey(f.key)
      if (!id) continue
      const m = await this.decodeManifest(id, await this.folder.read(f.key))
      if (id === this.deviceId) this.changed = new Set(m.files.keys())
      manifests.push(
        await this.withIndex(m).catch((e: NodeJS.ErrnoException) => {
          throw e.code === 'ENOENT'
            ? new Error('This vault’s list of files is missing. Restore the folder from a backup or from S3.')
            : e
        }),
      )
    }
    // Normal sync can skip unavailable objects. Recovery must catch them before merging.
    if (verifyBackup) {
      const checked = new Set<string>()
      for (const m of manifests) {
        for (const id of Vault.refs(m.files, m.index)) {
          signal?.throwIfAborted()
          if (checked.has(id)) continue
          try {
            await this.getObject(id)
          } catch {
            throw new Error('A file in this backup is missing or damaged. Try another backup.')
          }
          checked.add(id)
        }
      }
    }
    const own = manifests.find((m) => m.device === this.deviceId)
    if (own) {
      this.files = own.files
      this.index = own.index
      this.rev = own.rev
      this.updated = own.updated
      this.gc = own.gc ?? {}
      this.peers = own.peers ?? {}
    }
    await this.collectLocal(manifests)
    // Manifests from other devices show up when a vault folder is copied between computers.
    for (const m of manifests) if (m !== own) await this.merge(m)
    if (!own) await this.persist()
    await Promise.all(
      [...this.files].map(async ([p, e]) => {
        if (e.b && isMarkdown(p)) await this.text(e.b).catch(() => {})
      }),
    )
  }

  /** Runs changes one at a time, so a save and a sync can't interleave. */
  private run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(() => {
      if (this.closed) throw new Error('The vault is locked.')
      return fn()
    })
    this.queue = next.catch(() => {})
    return next
  }

  async close(): Promise<void> {
    if (this.closed) return
    await this.queue
    this.closed = true
    c.wipe(this.keys)
    this.files.clear()
    this.texts.clear()
    this.tagged.clear()
    this.taskCache.clear()
    this.removeAllListeners()
  }

  // ---- encrypted storage

  /** The device file. `local` holds what only this device needs, and stays out of the bucket. */
  private async encodeManifest(
    index: string | null,
    paths: Iterable<string>,
    local: Pick<Manifest, 'gc' | 'peers'> = {},
  ): Promise<Uint8Array> {
    const json = JSON.stringify({
      version: 2,
      device: this.deviceId,
      name: this.deviceName,
      rev: this.rev,
      updated: this.updated,
      index,
      files: [...paths].flatMap((p) => (this.files.has(p) ? [[p, this.files.get(p)]] : [])),
      ...local,
    })
    const z = await zip(json)
    if (this.keys.length > 1) return c.seal(c.KIND_DEVICE, this.deviceId, z, true, this.keys)
    // Versions up to 0.2.1 can open this, and then ask to be updated. Gzip ignores the zeros.
    const padded = new Uint8Array(c.paddedSize(z.length))
    padded.set(z)
    return c.sealV1(c.KIND_DEVICE, this.deviceId, padded, this.keys[0])
  }

  async decodeManifest(device: string, box: Uint8Array): Promise<Manifest> {
    const json = JSON.parse(text.decode((await this.unseal(c.KIND_DEVICE, device, box)).data))
    if (json.version !== 1 && json.version !== 2)
      throw new Error('Another device uses a newer version of Graphite. Update Graphite on this one.')
    return { ...json, index: json.index ?? null, files: new Map(json.files) }
  }

  /** Fills in what a manifest leaves to its index, which has to be in the folder already. */
  async withIndex(m: Manifest): Promise<Manifest> {
    if (!m.index) return m
    const { files } = JSON.parse(text.decode(await this.getObject(m.index)))
    return { ...m, files: new Map([...files, ...m.files]) }
  }

  /**
   * Writes the device file. Once it lists too many changes, they all go into a
   * new index first. The old index stays until the vault is next opened, since
   * a sync may still be uploading it.
   */
  private async persist() {
    let { index, changed } = this
    if ((await this.encodeManifest(index, changed)).length > this.changesLimit) {
      index = await this.putObject(utf8.encode(JSON.stringify({ files: [...this.files] })))
      changed = new Set()
    }
    const local = { gc: this.gc, peers: this.peers }
    await this.folder.write(deviceKey(this.deviceId), await this.encodeManifest(index, changed, local))
    this.index = index
    this.changed = changed
  }

  /** Saves the manifest. Until this finishes, the previous state is what's on disk. */
  private async commit(updates: Map<string, Entry>): Promise<void> {
    if (!updates.size) return
    const before = new Map([...updates.keys()].map((p) => [p, this.files.get(p)]))
    const { rev, updated } = this
    for (const [p, e] of updates) {
      this.files.set(p, e)
      this.changed.add(p)
    }
    this.rev++
    this.updated = this.now()
    try {
      await this.persist()
    } catch (e) {
      for (const [p, old] of before) old ? this.files.set(p, old) : this.files.delete(p)
      this.rev = rev
      this.updated = updated
      throw e
    }
    this.emit('change', [...updates.keys()])
    this.emit('commit', [...updates.keys()])
  }

  private async putObject(data: Uint8Array): Promise<string> {
    const id = c.objectId(data, this.keys[0])
    if (await this.folder.has(objectKey(id))) return id
    const small = async (d: Uint8Array) => {
      const z = await zip(d)
      return z.length < d.length ? z : null
    }
    const packed = data.length <= SAMPLE || (await small(data.subarray(0, SAMPLE))) ? await small(data) : null
    await this.folder.write(objectKey(id), c.seal(c.KIND_OBJECT, id, packed ?? data, !!packed, this.keys))
    return id
  }

  private async unseal(kind: number, name: string, box: Uint8Array) {
    const { data, packed, keys } = c.open(kind, name, box, this.keys)
    return { data: packed ? await unzip(data) : data, keys }
  }

  private async getObject(id: string): Promise<Uint8Array> {
    return (await this.unseal(c.KIND_OBJECT, id, await this.folder.read(objectKey(id)))).data
  }

  private async text(id: string): Promise<string> {
    let t = this.texts.get(id)
    if (t === undefined) {
      t = text.decode(await this.getObject(id))
      this.texts.set(id, t)
    }
    return t
  }

  // ---- reading

  private live(path: string): Entry & { b: string } {
    const e = this.files.get(path)
    if (!e?.b) throw new Error(`“${path}” doesn’t exist.`)
    return e as Entry & { b: string }
  }

  /** Where a file went, if it was renamed. */
  movedTo(path: string): string | null {
    for (let hops = 0; hops < 20; hops++) {
      const e = this.files.get(path)
      if (e?.b) return path
      if (!e?.m) return null
      path = e.m
    }
    return null
  }

  exists(path: string): boolean {
    return !!this.files.get(path)?.b
  }

  paths(): string[] {
    return [...this.files].filter(([, e]) => e.b).map(([p]) => p)
  }

  private words = new Map<string, number>()
  /** Tasks and tags in each current note, keyed by object like the texts. */
  private taskCache = new Map<string, OpenTask[]>()
  private tagged = new Map<string, FoundTag[]>()

  private tagsIn(blob: string): FoundTag[] {
    let t = this.tagged.get(blob)
    if (!t) {
      t = findTags(this.texts.get(blob) ?? '')
      this.tagged.set(blob, t)
    }
    return t
  }

  /** Every tag in the vault. */
  tags(): TagInfo[] {
    const notes: string[][] = []
    for (const [path, e] of this.files)
      if (e.b && isMarkdown(path) && !isHidden(path)) notes.push(this.tagsIn(e.b).map((t) => t.name))
    return countTags(notes)
  }

  list(): FileInfo[] {
    const out: FileInfo[] = []
    for (const [path, e] of this.files) {
      if (!e.b) continue
      let words = 0
      if (isMarkdown(path)) {
        words = this.words.get(e.b) ?? -1
        if (words < 0) {
          words = this.texts.get(e.b)?.match(/[\p{L}\p{N}]+(['’][\p{L}]+)*/gu)?.length ?? 0
          this.words.set(e.b, words)
        }
      }
      out.push({ path, blob: e.b, time: e.t, size: e.s, words })
    }
    return out.sort((a, b) => (a.path < b.path ? -1 : 1))
  }

  async readText(path: string): Promise<SaveResult> {
    const { b } = this.live(path)
    return { blob: b, text: await this.text(b) }
  }

  readBytes(path: string): Promise<Uint8Array> {
    return this.getObject(this.live(path).b)
  }

  // ---- writing

  /** A new version of `path` on top of whatever is there now. */
  private next(path: string, blob: string | null, size: number, extra: { h?: Version[]; keep?: boolean } = {}): Entry {
    const old = this.files.get(path)
    const last = old && (blob === null || extra.keep ? pin(old) : strip(old))
    const h =
      path === WORKSPACE_PATH ? [] : thin([...(extra.h ?? []), ...(old ? [...old.h, last!] : [])], this.deviceId)
    const t = this.now()
    return {
      v: bump(old?.v ?? {}, this.deviceId, t),
      b: blob,
      t,
      d: this.deviceId,
      s: size,
      h,
      // Versions moved in from another path may be older than what was erased here, so forget that mark.
      ...(old?.p && !extra.h ? { p: old.p } : {}),
    }
  }

  private async put(path: string, content: string | Uint8Array, keep = false): Promise<string> {
    const data = typeof content === 'string' ? utf8.encode(content) : content
    const blob = await this.putObject(data)
    if (typeof content === 'string') this.texts.set(blob, content)
    const old = this.files.get(path)?.b
    if (old !== blob) {
      await this.commit(new Map([[path, this.next(path, blob, data.length, { keep })]]))
      if (old) this.forget(old)
    }
    return blob
  }

  /** Drops the decrypted copy of a superseded version; it can be read again from disk. */
  private forget(blob: string) {
    for (const [p, e] of this.files) if (e.b === blob && isMarkdown(p)) return
    this.texts.delete(blob)
    this.words.delete(blob)
    this.tagged.delete(blob)
    this.taskCache.delete(blob)
  }

  private taken(path: string): boolean {
    const p = path.toLowerCase()
    return this.paths().some((x) => x.toLowerCase() === p)
  }

  create(path: string, content: string | Uint8Array): Promise<string> {
    path = normalizePath(path)
    return this.run(async () => {
      if (this.taken(path)) throw new Error(`“${path}” already exists.`)
      return this.put(path, content)
    })
  }

  /**
   * Creates a file under a free name, adding a number if it has to. With `alone`,
   * no file in any folder may have that name, so links by name can't mix them up.
   */
  createUnique(path: string, content: string | Uint8Array, alone = false): Promise<string> {
    path = normalizePath(path)
    return this.run(async () => {
      const m = path.match(/^(.*?)(\.[^./]+)?$/s)!
      const names = new Set(alone ? this.paths().map((x) => basename(x).toLowerCase()) : [])
      let p = path
      for (let n = 2; this.taken(p) || names.has(basename(p).toLowerCase()); n++) p = `${m[1]} ${n}${m[2] ?? ''}`
      await this.put(p, content)
      return p
    })
  }

  /** Adds a batch of files in one step. Identical files are skipped; clashing names get a number. */
  addMany(files: { path: string; data: Uint8Array; time?: number }[]): Promise<{ added: number; skipped: number }> {
    return this.run(async () => {
      const names = new Map(this.paths().map((p) => [p.toLowerCase(), this.files.get(p)!.b]))
      const updates = new Map<string, Entry>()
      let skipped = 0
      const blobs = await Promise.all(files.map((f) => this.putObject(f.data)))
      for (const [i, f] of files.entries()) {
        const path = normalizePath(f.path)
        const m = path.match(/^(.*?)(\.[^./]+)?$/s)!
        let p = path
        let n = 2
        while (names.has(p.toLowerCase()) && names.get(p.toLowerCase()) !== blobs[i]) p = `${m[1]} ${n++}${m[2] ?? ''}`
        if (names.has(p.toLowerCase())) {
          skipped++
          continue
        }
        names.set(p.toLowerCase(), blobs[i]!)
        if (isMarkdown(p)) this.texts.set(blobs[i]!, text.decode(f.data))
        const e = this.next(p, blobs[i]!, f.data.length)
        updates.set(p, f.time ? { ...e, t: Math.min(Math.round(f.time), e.t) } : e)
      }
      await this.commit(updates)
      return { added: updates.size, skipped }
    })
  }

  // Read and append in the same queue as sync and editor saves.
  appendCapture(path: string, initial: string, entry: string): Promise<void> {
    path = normalizePath(path)
    return this.run(async () => {
      if (!entry.trim() || !isMarkdown(path)) throw new Error('Enter a thought to capture.')
      const blob = this.files.get(path)?.b
      const before = blob ? await this.text(blob) : initial
      const gap = !before || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n'
      await this.put(path, before + gap + entry)
    })
  }

  statistics() {
    return noteStatistics(this.list(), this.texts)
  }

  tasks(): TaskGroup[] {
    const groups: TaskGroup[] = []
    for (const [path, e] of this.files) {
      if (!e.b || !isMarkdown(path) || isHidden(path) || path.startsWith('Templates/')) continue
      let tasks = this.taskCache.get(e.b)
      if (!tasks) {
        tasks = openTasks(this.texts.get(e.b) ?? '')
        this.taskCache.set(e.b, tasks)
      }
      if (tasks.length) groups.push({ path, blob: e.b, tasks })
    }
    return groups.sort((a, b) => a.path.localeCompare(b.path))
  }

  completeTask(path: string, blob: string, offset: number): Promise<void> {
    return this.run(async () => {
      const text = this.texts.get(blob)
      if (!text || this.files.get(path)?.b !== blob || !openTasks(text).some((t) => t.offset === offset))
        throw new Error('This note changed. Check the updated list and try again.')
      await this.put(path, text.slice(0, offset) + '[x]' + text.slice(offset + 3))
    })
  }

  write(path: string, content: string | Uint8Array): Promise<string> {
    path = normalizePath(path)
    return this.run(() => this.put(path, content))
  }

  /**
   * Saves an edit made on top of version `base`. If a sync changed the note in
   * the meantime, both sets of edits are merged and the result is returned.
   */
  saveText(path: string, content: string, base: string | null): Promise<SaveResult> {
    return this.run(async () => {
      const head = this.files.get(path)
      let merged = content
      let keep = false
      if (head?.b && head.b !== base) {
        const o = base ? await this.text(base).catch(() => null) : null
        merged = mergeText(o, await this.text(head.b), content)
        // Keep what was typed as its own version too, in case the merge reads badly.
        if (merged !== content) {
          await this.put(path, content, true)
          keep = true
        }
      }
      return { blob: await this.put(path, merged, keep), text: merged }
    })
  }

  remove(paths: string[]): Promise<void> {
    return this.run(async () => {
      const updates = new Map<string, Entry>()
      // One time for all of them, so they stay together in the trash.
      const t = this.now()
      const blobs: string[] = []
      for (const p of paths) {
        const b = this.files.get(p)?.b
        if (!b) continue
        updates.set(p, { ...this.next(p, null, 0), t })
        blobs.push(b)
      }
      await this.commit(updates)
      for (const b of blobs) this.forget(b)
    })
  }

  /** Puts deleted files back where they were. */
  undelete(paths: string[]): Promise<void> {
    return this.run(async () => {
      const updates = new Map<string, Entry>()
      for (const p of paths) {
        const e = this.files.get(p)
        const last = e?.h.at(-1)
        if (!e || e.b || !last?.b) continue
        if (this.taken(p)) throw new Error(`“${p}” already exists.`)
        const next = this.next(p, last.b, last.s)
        // The writing hasn't changed, so neither does its date.
        updates.set(p, { ...next, t: last.t, h: next.h.filter((x) => x.b !== last.b || x.t < last.t) })
      }
      for (const e of updates.values()) if (e.b) await this.warm(e.b, updates)
      await this.commit(updates)
    })
  }

  /**
   * Deletes files in the trash for good, with their history. Other devices do the
   * same when they sync. Anything that isn't in the trash is left alone.
   */
  erase(paths: string[]): Promise<void> {
    return this.run(async () => {
      const gone = new Set(paths.filter((p) => this.files.get(p)?.b === null && !this.files.get(p)!.m))
      const updates = new Map<string, Entry>()
      const blobs: string[] = []
      for (const [path, e] of this.files) {
        // Names it had before a rename remember its text too.
        if (e.b !== null || !gone.has(this.lastName(path))) continue
        for (const x of e.h) if (x.b) blobs.push(x.b)
        const { h: _, ...kept } = this.next(path, null, 0)
        const p = e.h.reduce((v, x) => joinVV(v, x.v), joinVV(e.p ?? {}, e.v))
        updates.set(path, { ...kept, t: e.t, h: [], p, ...(e.m ? { m: e.m } : {}) })
      }
      await this.commit(updates)
      await this.drop(blobs)
    })
  }

  /** The end of a chain of renames. */
  private lastName(path: string): string {
    for (let hops = 0; hops < 20; hops++) {
      const e = this.files.get(path)
      if (e?.b || !e?.m) break
      path = e.m
    }
    return path
  }

  /** Removes stored versions that nothing refers to any more. */
  private async drop(blobs: string[]) {
    if (!blobs.length) return
    const refs = Vault.refs(this.files)
    for (const b of new Set(blobs)) {
      if (refs.has(b)) continue
      this.texts.delete(b)
      this.words.delete(b)
      this.tagged.delete(b)
      this.taskCache.delete(b)
      // Whatever can't be removed now goes when the vault is next opened.
      await this.folder.remove(objectKey(b)).catch(() => {})
    }
  }

  /** Renames files and rewrites the links that point at them, in one step. */
  rename(moves: [from: string, to: string][]): Promise<void> {
    const list = moves.map(([a, b]) => [a, normalizePath(b)] as const).filter(([a, b]) => a !== b)
    return this.run(async () => {
      const from = new Set(list.map(([a]) => a.toLowerCase()))
      const map = new Map(list)
      if (new Set(list.map(([, b]) => b.toLowerCase())).size !== list.length)
        throw new Error('Two files can’t have the same name.')
      for (const [a, b] of list) {
        this.live(a)
        if (this.taken(b) && !from.has(b.toLowerCase())) throw new Error(`“${b}” already exists.`)
      }
      const before = this.paths()
      const oldLinks = new LinkResolver(before)
      const newLinks = new LinkResolver(before.map((p) => map.get(p) ?? p))
      const updates = new Map<string, Entry>()

      const rewritten = new Map<string, { blob: string; size: number }>()
      for (const p of before) {
        if (!isMarkdown(p)) continue
        const src = await this.text(this.live(p).b)
        const out = relink(src, oldLinks, newLinks, map)
        if (out === src) continue
        const data = utf8.encode(out)
        const blob = await this.putObject(data)
        this.texts.set(blob, out)
        rewritten.set(p, { blob, size: data.length })
      }
      for (const [a] of list) updates.set(a, { ...this.next(a, null, 0), m: map.get(a)! })
      for (const [a, b] of list) {
        const e = this.live(a)
        const w = rewritten.get(a) ?? { blob: e.b, size: e.s }
        // The writing hasn't changed, so neither does its date.
        updates.set(b, { ...this.next(b, w.blob, w.size, { h: [...e.h, strip(e)] }), t: e.t })
        rewritten.delete(a)
      }
      for (const [p, w] of rewritten) updates.set(p, this.next(p, w.blob, w.size))
      await this.commit(updates)
    })
  }

  // ---- history

  history(path: string): VersionInfo[] {
    const e = this.files.get(path)
    if (!e) return []
    return [strip(e), ...[...e.h].reverse()].map((x) => ({ blob: x.b, time: x.t, device: x.d, size: x.s }))
  }

  versionText(blob: string): Promise<string> {
    return this.text(blob)
  }

  deleted(): DeletedInfo[] {
    const out: DeletedInfo[] = []
    for (const [path, e] of this.files) {
      const last = e.h.at(-1)
      if (e.b === null && !e.m && last?.b && !isHidden(path)) out.push({ path, blob: last.b, time: e.t })
    }
    return out.sort((a, b) => b.time - a.time || (a.path < b.path ? -1 : 1))
  }

  restore(path: string, blob: string): Promise<void> {
    return this.run(async () => {
      if (!this.exists(path) && this.taken(path)) throw new Error(`“${path}” already exists.`)
      const data = await this.getObject(blob)
      if (this.files.get(path)?.b !== blob) await this.commit(new Map([[path, this.next(path, blob, data.length)]]))
    })
  }

  // ---- search and links

  /** Notes with every word or quoted phrase of the query in them. Daily notes are dated by their day, others by their last change. */
  search(query: string, filter: SearchFilter, daily: DailyNames, limit = SEARCH_LIMIT): SearchHit[] {
    const all = parseQuery(query)
    if (!all.length) return []
    const terms = all.filter((t) => !isTag(t))
    const known = this.tags().map((t) => fold(t.name))
    const wanted = all.filter(isTag).map((t) => {
      const w = t.slice(1)
      // Until a whole tag has been typed, every tag that starts that way counts.
      return known.includes(w) ? (name: string) => tagIn(name, w) : (name: string) => fold(name).startsWith(w)
    })
    const whole = terms.join(' ')
    const hits: (SearchHit & { rank: number; time: number })[] = []
    for (const [path, e] of this.files) {
      if (!e.b || !isMarkdown(path) || isHidden(path)) continue
      if (filter.folder && !path.startsWith(filter.folder + '/')) continue
      if (filter.from || filter.to) {
        const day = isoDate(dateOfDaily(daily, path) ?? new Date(e.t))
        if ((filter.from && day < filter.from) || (filter.to && day > filter.to)) continue
      }
      const body = this.texts.get(e.b) ?? ''
      const low = fold(body)
      const title = fold(path.slice(0, -3))
      if (!terms.every((t) => title.includes(t) || low.includes(t))) continue
      const tags = wanted.length ? this.tagsIn(e.b) : []
      if (!wanted.every((w) => tags.some((t) => w(t.name)))) continue
      const marks = tags.filter((t) => wanted.some((w) => w(t.name)))
      const matches: SearchHit['matches'] = []
      let offset = 0
      const lines = body.split('\n')
      const folded = low.split('\n')
      for (let i = 0; i < lines.length && matches.length < 4; i++) {
        const line = lines[i]!
        const term = terms.length ? [whole, ...terms].find((t) => folded[i]!.includes(t)) : undefined
        const tag = marks.find((t) => t.from >= offset && t.to <= offset + line.length)
        const at = term ? locate(line, term) : tag && { from: tag.from - offset, to: tag.to - offset }
        if (at) {
          const start = Math.max(0, at.from - 40)
          const lead = start > 0 ? '…' : ''
          matches.push({
            line: i,
            text: lead + line.slice(start, at.to + 100),
            from: lead.length + at.from - start,
            to: lead.length + at.to - start,
            offset: offset + at.from,
          })
        }
        offset += line.length + 1
      }
      const inTitle = terms.length > 0 && terms.every((t) => title.includes(t))
      hits.push({
        path,
        title: inTitle,
        matches,
        rank: (inTitle ? 2 : 0) + (whole && low.includes(whole) ? 1 : 0),
        time: e.t,
      })
    }
    return hits
      .sort((a, b) => b.rank - a.rank || b.time - a.time)
      .slice(0, limit)
      .map(({ path, title, matches }) => ({ path, title, matches }))
  }

  backlinks(path: string): Backlink[] {
    const links = new LinkResolver(this.paths())
    const out: Backlink[] = []
    for (const [p, e] of this.files) {
      if (!e.b || p === path || !isMarkdown(p) || isHidden(p)) continue
      const body = this.texts.get(e.b) ?? ''
      for (const l of parseWikiLinks(body)) {
        if (links.resolve(l.target) !== path) continue
        const start = body.lastIndexOf('\n', l.from - 1) + 1
        const end = body.indexOf('\n', l.to)
        out.push({
          path: p,
          text: body
            .slice(start, end < 0 ? undefined : end)
            .trim()
            .slice(0, 300),
          offset: l.from,
        })
      }
    }
    return out
  }

  /** Pictures and other media that no note uses. When unsure, a file counts as used. */
  async unused(): Promise<UnusedMedia> {
    const media = this.list().filter((f) => isMedia(f.path) && !isHidden(f.path))
    const names = new Set(media.map((f) => basename(f.path).toLowerCase()))
    const links = new LinkResolver(this.paths())
    const used = new Set<string>()
    const mentioned = new Set<string>()
    const unread: string[] = []
    for (const [p, e] of [...this.files]) {
      const note = isMarkdown(p)
      if (!e.b || !(note || (/\.(canvas|json|html?)$/i.test(p) && !isHidden(p)))) continue
      let body: string
      try {
        body = this.texts.get(e.b) ?? (note ? await this.text(e.b) : text.decode(await this.getObject(e.b)))
      } catch {
        unread.push(p)
        continue
      }
      // What a link leads to is certain. Any other mention of a name counts for every file called that.
      let rest = ''
      let at = 0
      for (const l of [...parseWikiLinks(body), ...parsePathLinks(body)].sort((a, b) => a.from - b.from)) {
        const to = links.resolve(l.target)
        if (!to) continue
        used.add(to)
        rest += `${body.slice(at, l.from)}\n`
        at = l.to
      }
      for (const n of namesIn(rest + body.slice(at), names)) mentioned.add(n)
    }
    return {
      files: media.filter((f) => !used.has(f.path) && !mentioned.has(basename(f.path).toLowerCase())),
      unread,
    }
  }

  /** What every file in the vault folder is for. */
  async describe(): Promise<StoredFile[]> {
    const what = new Map<string, string>()
    for (const [p, e] of this.files) {
      for (const x of e.h)
        if (x.b && !what.has(x.b)) what.set(x.b, e.b || e.m ? `Earlier version of ${p}` : `In the trash: ${p}`)
    }
    for (const [p, e] of this.files) if (e.b) what.set(e.b, p)
    for (const id of Object.values(this.peers)) what.set(id, 'Another device’s list of files and versions')
    if (this.index) what.set(this.index, 'This device’s list of files and versions')
    return (await this.folder.list()).map(({ key, size }) => {
      const id = objectOfKey(key)
      const dev = deviceOfKey(key)
      return {
        path: key,
        size,
        what:
          key === HEADER_KEY
            ? 'Key settings and the locked master key (the only file that isn’t encrypted)'
            : key === NEXT_HEADER_KEY
              ? 'New key settings from another device, waiting for their password (also not encrypted)'
              : dev
                ? dev === this.deviceId
                  ? 'This device’s list of files and versions'
                  : 'Another device’s list of files and versions'
                : id
                  ? (what.get(id) ?? 'Leftover, cleaned up when the vault is next opened')
                  : 'Not written by Graphite',
      }
    })
  }

  // ---- password

  changePassword(current: string, next: string): Promise<void> {
    return this.run(async () => {
      c.wipe(c.openHeader(this.header, current))
      const h = c.rewrapHeader(this.header, this.keys, next)
      await this.folder.write(HEADER_KEY, headerJson(h))
      this.header = h
      this.emit('commit', [])
    })
  }

  /** Makes a new master key, locked with a new password. Nothing uses it until useKey(). */
  prepareKey(current: string, next: string): Promise<NewKey> {
    return this.run(async () => {
      c.wipe(c.openHeader(this.header, current))
      if (next.normalize('NFKC') === current.normalize('NFKC'))
        throw new Error('Choose a password you haven’t used for this vault.')
      // Our key is already out of date. Another one on top could never be joined with the new one.
      if (await this.folder.has(NEXT_HEADER_KEY)) throw new KeyReplaced()
      return c.replaceKey(this.header, this.keys, next)
    })
  }

  /** From here on, everything is written with the new key. */
  useKey({ header, keys }: NewKey): Promise<void> {
    return this.run(async () => {
      // This goes first: the new key also opens files made with the old one, but not the other way around.
      await this.folder.write(HEADER_KEY, headerJson(header))
      this.header = header
      this.keys = keys
      // A new revision, so the device file is sent again and the others notice the key.
      this.rev++
      // The key is in use whether or not this works, and the next change writes the file again.
      await this.persist().catch(() => this.rev--)
      this.emit('commit', [])
    })
  }

  /** Takes a password change made on another device, once it proves it knows the master key. */
  adoptHeader(h: c.VaultHeader): Promise<'adopted' | 'kept'> {
    return this.run(async () => {
      if (h.id !== this.header.id) throw new Error('The bucket holds a different vault. Use another prefix.')
      const [key, ...older] = this.keys
      if (!c.verifyHeader(h, key)) {
        // Made with a key that has been replaced since, so ours goes back in its place.
        if (older.some((k) => c.verifyHeader(h, k))) return 'kept'
        if (h.version === 1) throw new Error('vault.json in the bucket has been altered. Not syncing.')
        const json = headerJson(h)
        const had = await this.folder.read(NEXT_HEADER_KEY).catch(() => null)
        if (had?.toString('utf8') !== json) await this.folder.write(NEXT_HEADER_KEY, json)
        throw new KeyReplaced()
      }
      const mine = this.header
      const newer = h.revision > mine.revision || (h.revision === mine.revision && h.mac > mine.mac)
      if (!newer) return 'kept'
      await this.folder.write(HEADER_KEY, headerJson(h))
      this.header = h
      return 'adopted'
    })
  }

  // ---- merging with other devices

  static refs(files: Map<string, Entry>, index: string | null = null): Set<string> {
    const out = new Set<string>(index ? [index] : [])
    for (const e of files.values()) {
      if (e.b) out.add(e.b)
      for (const x of e.h) if (x.b) out.add(x.b)
    }
    return out
  }

  /** Objects needed before `m` can be merged. */
  async missing(m: Manifest): Promise<string[]> {
    const want = new Set<string>()
    for (const [p, e] of m.files) {
      const mine = this.files.get(p)
      const order = mine && compare(e.v, mine.v)
      if (order === 'before' || (order === 'equal' && mine!.b === e.b)) continue
      if (e.b) want.add(e.b)
      const purged = order === 'concurrent' ? joinVV(mine!.p ?? {}, e.p ?? {}) : e.p
      for (const x of unpurged(e.h, purged)) if (x.b) want.add(x.b)
    }
    const out: string[] = []
    for (const id of want) if (!(await this.folder.has(objectKey(id)))) out.push(id)
    return out
  }

  /** Stores a downloaded object after checking it decrypts to what its name promises. */
  async receive(id: string, box: Uint8Array): Promise<void> {
    const { data, keys } = await this.unseal(c.KIND_OBJECT, id, box)
    if (c.objectId(data, keys) !== id) throw new Error('A downloaded file is damaged.')
    await this.folder.write(objectKey(id), box)
  }

  /** Folds another device's state into ours. Every device ends up with the same result. */
  merge(m: Manifest): Promise<string[]> {
    return this.run(async () => {
      const updates = new Map<string, Entry>()
      const erased: string[] = []
      for (const [path, theirs] of m.files) {
        const mine = updates.get(path) ?? this.files.get(path)
        if (theirs.b && !(await this.folder.has(objectKey(theirs.b)))) continue
        if (!mine) {
          updates.set(path, { ...theirs, h: await this.available(theirs.h) })
          continue
        }
        let order = compare(mine.v, theirs.v)
        if (order === 'equal' && mine.b !== theirs.b) order = 'concurrent'
        if (order === 'equal' || order === 'after') continue
        if (theirs.p) for (const x of [mine, ...mine.h]) if (x.b) erased.push(x.b)
        if (order === 'before') {
          const h = thin(await this.available(unpurged([...mine.h, ...theirs.h, strip(mine)], theirs.p)), this.deviceId)
          updates.set(path, {
            ...theirs,
            h: path === WORKSPACE_PATH ? [] : h.filter((x) => x.b !== theirs.b || x.t < theirs.t),
          })
          continue
        }
        for (const [p, e] of await this.reconcile(path, mine, theirs)) updates.set(p, e)
      }
      for (const e of updates.values()) if (e.b) await this.warm(e.b, updates)
      await this.commit(updates)
      await this.drop(erased)
      return [...updates.keys()]
    })
  }

  private async warm(blob: string, updates: Map<string, Entry>) {
    for (const [p, e] of updates) if (e.b === blob && isMarkdown(p)) return void (await this.text(blob))
  }

  private async available(versions: Version[]): Promise<Version[]> {
    const out: Version[] = []
    for (const x of versions) if (!x.b || (await this.folder.has(objectKey(x.b)))) out.push(x)
    return out
  }

  private async reconcile(path: string, mine: Entry, theirs: Entry): Promise<[string, Entry][]> {
    const v = joinVV(mine.v, theirs.v)
    const p = mine.p || theirs.p ? { p: joinVV(mine.p ?? {}, theirs.p ?? {}) } : {}
    // Both devices sort the two sides the same way, so both reach the same answer.
    const [older, newer] =
      mine.t < theirs.t || (mine.t === theirs.t && (mine.b ?? '') < (theirs.b ?? '')) ? [mine, theirs] : [theirs, mine]
    const h =
      path === WORKSPACE_PATH
        ? []
        : thin(
            await this.available(
              unpurged([...mine.h, ...theirs.h, ...[mine, theirs].map(mine.b === theirs.b ? strip : pin)], p.p),
            ),
            this.deviceId,
          )
    if (mine.b === theirs.b) return [[path, { ...strip(newer), v, h, ...p, ...(newer.m ? { m: newer.m } : {}) }]]

    const t = this.now()
    const make = (b: string, s: number): Entry => ({
      v: bump(v, this.deviceId, t),
      b,
      t: newer.t,
      d: this.deviceId,
      s,
      h,
      ...p,
    })

    // An edit beats a deletion.
    if (!mine.b || !theirs.b) {
      const kept = mine.b ? mine : theirs
      return [[path, make(kept.b!, kept.s)]]
    }

    if (isMarkdown(path) || path.endsWith('.json')) {
      const merge = isMarkdown(path) ? mergeText : mergeJson
      const o = await this.baseText([...mine.h, ...theirs.h], [mine.v], [theirs.v], merge)
      const [a, b] = [await this.text(older.b!), await this.text(newer.b!)]
      const merged = utf8.encode(merge(o, a, b))
      return [[path, make(await this.putObject(merged), merged.length)]]
    }

    // Pictures and the like can't be merged: keep both, the older one under a new name.
    const m = basename(path).match(/^(.*?)(\.[^.]+)?$/s)!
    const copy = join(dirname(path), `${m[1]} (conflict ${older.b!.slice(0, 6)})${m[2] ?? ''}`)
    const out: [string, Entry][] = [[path, make(newer.b!, newer.s)]]
    if (!this.exists(copy)) out.push([copy, this.next(copy, older.b, older.s)])
    return out
  }

  /**
   * What both sides of a merge started from. If that's several versions, they're
   * merged first: with only one of them, what's in the others would look like
   * something both sides had just written, and could end up in the note twice.
   */
  private async baseText(
    known: Version[],
    a: VV[],
    b: VV[],
    merge: typeof mergeText,
    depth = 0,
  ): Promise<string | null> {
    let out: string | null = null
    const seen: VV[] = []
    const bases = commonBases(known, a, b)
    // Far enough back it no longer matters, and each step can double the work.
    for (const x of depth < 4 ? bases : bases.slice(-1)) {
      const t = await this.text(x.b!).catch(() => null)
      if (t === null) continue
      out = out === null ? t : merge(await this.baseText(known, seen, [x.v], merge, depth + 1), out, t)
      seen.push(x.v)
    }
    return out
  }

  // ---- for sync

  revision(): number {
    return this.rev
  }

  /** An encrypted manifest and the objects it needs, taken at one moment. */
  snapshot(): Promise<{ rev: number; manifest: Uint8Array; index: string | null; refs: Set<string> }> {
    return this.run(async () => ({
      rev: this.rev,
      manifest: await this.encodeManifest(this.index, this.changed),
      index: this.index,
      refs: Vault.refs(this.files, this.index),
    }))
  }

  /** Remembers which index another device uses, so its file is kept between sessions. */
  keepIndex(device: string, index: string | null): Promise<void> {
    return this.run(async () => {
      if ((this.peers[device] ?? null) === index) return
      const { [device]: _, ...rest } = this.peers
      this.peers = index ? { ...rest, [device]: index } : rest
      await this.persist()
    })
  }

  /** Forgets the indexes of devices that are gone. */
  async keepPeers(devices: string[]): Promise<void> {
    for (const id of Object.keys(this.peers)) if (!devices.includes(id)) await this.keepIndex(id, null)
  }

  /**
   * What's in the vault folder at one moment, for a backup: the files that
   * change, and the names of the objects they need, which never do.
   */
  contents(): Promise<{ small: Map<string, Uint8Array>; objects: string[] }> {
    return this.run(async () => {
      const small = new Map<string, Uint8Array>()
      const objects: string[] = []
      for (const { key } of await this.folder.list()) {
        if (objectOfKey(key)) objects.push(key)
        else if (key !== BACKUP_MARK && !/(^|\/)\.tmp-/.test(key)) small.set(key, await this.folder.read(key))
      }
      return { small, objects }
    })
  }

  /** Every file in the vault folder, for a backup. */
  async copy(): Promise<Map<string, Uint8Array>> {
    const { small: out, objects } = await this.contents()
    for (const k of objects) out.set(k, await this.folder.read(k))
    return out
  }

  /**
   * Given the unreferenced objects in the bucket, returns those that have been
   * unreferenced long enough that no device can still be about to use them.
   */
  expire(unused: string[], after = 14 * DAY): Promise<string[]> {
    return this.run(async () => {
      const now = this.now()
      const gc: Record<string, number> = {}
      for (const id of unused) gc[id] = this.gc[id] ?? now
      this.gc = gc
      await this.persist()
      return unused.filter((id) => now - gc[id]! >= after)
    })
  }

  private async collectLocal(manifests: Manifest[]) {
    const refs = new Set<string>()
    for (const m of manifests) for (const id of Vault.refs(m.files, m.index)) refs.add(id)
    for (const id of Object.values(this.peers)) refs.add(id)
    for (const f of await this.folder.list()) {
      const old = Date.now() - f.time > DAY
      const id = objectOfKey(f.key)
      if (old && ((id && !refs.has(id)) || /(^|\/)\.tmp-[0-9a-f]{12}$/.test(f.key))) await this.folder.remove(f.key)
    }
  }
}

/** Points links at files' new names, leaving headings and aliases alone. */
function relink(src: string, before: LinkResolver, after: LinkResolver, map: Map<string, string>): string {
  /** Where a link should lead now, or null if it can stay as it is. */
  const moved = (target: string): string | null => {
    const old = target && before.resolve(target)
    if (!old) return null
    const to = map.get(old) ?? old
    // Follow a rename even when the old text happens to work.
    return after.resolve(target) === to && (!map.has(old) || titleOf(old) === titleOf(to)) ? null : to
  }
  const edits: { from: number; to: number; text: string }[] = []
  for (const l of parseWikiLinks(src)) {
    const to = moved(l.target)
    if (!to) continue
    const from = l.from + (l.embed ? 3 : 2)
    const length = src.slice(from, l.to).match(/^[^\]|#]*/)![0].length
    edits.push({ from, to: from + length, text: after.linkText(to) })
  }
  for (const l of parsePathLinks(src)) {
    const to = moved(l.target)
    if (!to) continue
    // Other apps read these as paths, so only a bare name becomes one.
    const short = !l.target.includes('/') && after.resolve(basename(to)) === to
    const text = (l.target.startsWith('/') ? '/' : '') + (short ? basename(to) : to)
    edits.push({ from: l.from, to: l.to, text: encodePath(text, l.angled) })
  }
  let out = ''
  let at = 0
  for (const e of edits.sort((a, b) => a.from - b.from)) {
    out += src.slice(at, e.from) + e.text
    at = e.to
  }
  return out + src.slice(at)
}
