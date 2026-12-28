import { EventEmitter } from 'node:events'
import type { DeviceInfo, SyncStatus } from '../shared/types.ts'
import { WORKSPACE_PATH } from '../shared/types.ts'
import { parseHeader, UnknownKey } from './crypto.ts'
import type { Remote } from './s3.ts'
import { Unreachable } from './s3.ts'
import { deviceKey, deviceOfKey, HEADER_KEY, objectKey, objectOfKey } from './store.ts'
import type { Manifest, NewKey } from './vault.ts'
import { headerJson, Vault } from './vault.ts'

const HEADER_EVERY = 10
/** Changes go up this long after the last one, but during steady writing at least this often. */
const SETTLE = 10_000
const AT_LEAST = 60_000

export class IdentityClash extends Error {
  constructor() {
    super(
      'Another copy of this vault is syncing as this device. Lock and unlock the vault to give this copy its own identity.',
    )
  }
}

export interface SyncerOptions {
  /** Time between looks for other devices' changes. 0 turns off everything automatic. */
  pollMs?: number | (() => number)
  /** How long the connection may be down before the status mentions it. */
  quietMs?: number
  /** How long a new key has to stay in the bucket before it's used, in case another device replaces it too. */
  keyWaitMs?: number
  /** Called after our manifest reaches the bucket. */
  onPushed?: (rev: number) => void
  /** Called when another copy turns out to be using our identity. */
  onClash?: () => void
}

/**
 * Sync in four steps: read the other devices' manifests, fetch the objects they
 * mention, merge, then upload our objects and finally our manifest.
 *
 * Objects never change once written, and each manifest has exactly one writer,
 * so two devices can never overwrite each other. Our work becomes visible to
 * others all at once, when the manifest lands.
 */
export class Syncer extends EventEmitter<{ status: [SyncStatus] }> {
  status: SyncStatus = { state: 'idle', pending: false, lastSync: null, progress: null, error: null }
  private etags = new Map<string, string>()
  private devices = new Map<string, DeviceInfo>()
  private sent = new Set<string>()
  /** Each device's index that has been merged, after which only the changes since need a look. */
  private merged = new Map<string, string | null>()
  private remoteHas: Set<string> | null = null
  private pushedRev = -1
  private pushedHeader = ''
  private passes = 0
  private failures = 0
  private offlineSince: number | null = null
  private timer: NodeJS.Timeout | null = null
  private running: Promise<void> | null = null
  private again = false
  /** When the oldest change that's waiting was made. */
  private changedAt: number | null = null
  private stopped = false

  constructor(
    private vault: Vault,
    private remote: Remote,
    private opts: SyncerOptions = {},
  ) {
    super()
    vault.on('commit', this.onCommit)
  }

  private onCommit = (paths: string[]) => {
    // Which note is open isn't worth a trip of its own. It goes along with the next one.
    if (paths.length && paths.every((p) => p === WORKSPACE_PATH)) return
    this.set({ pending: true })
    this.changedAt ??= Date.now()
    // After a failure the next try is already set. Putting it off with every save could mean never.
    if (!this.running && !this.failures) this.schedule(this.settle())
  }

  private settle = () => Math.max(0, Math.min(SETTLE, this.changedAt! + AT_LEAST - Date.now()))

  private backoff = () =>
    this.offlineSince
      ? Math.min(5000 * 2 ** (this.failures - 1), 60_000)
      : Math.min(15_000 * 2 ** (this.failures - 1), 300_000)

  start() {
    this.schedule(0)
  }

  async stop() {
    this.stopped = true
    this.vault.off('commit', this.onCommit)
    if (this.timer) clearTimeout(this.timer)
    await this.running?.catch(() => {})
  }

  private schedule(ms: number) {
    if (this.stopped || this.opts.pollMs === 0) return
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.sync().catch(() => {}), ms)
  }

  private set(patch: Partial<SyncStatus>) {
    this.status = { ...this.status, ...patch }
    this.emit('status', this.status)
  }

  /** Whether this device has anything the bucket doesn't, even just which note is open. */
  unsent = () => this.vault.revision() !== this.pushedRev || this.pushedHeader !== this.vault.header.mac

  /** Looks for changes when someone comes back to the app, unless that was only just done. */
  wake() {
    if (this.running || Date.now() - (this.status.lastSync ?? 0) < 30_000) return
    void this.sync().catch(() => {})
  }

  /** Runs a full sync, or joins the one in progress. `asked` is for when someone is watching for the result. */
  sync(asked = false): Promise<void> {
    if (this.stopped) return Promise.resolve()
    if (this.running) {
      this.again = true
      return this.running
    }
    if (this.timer) clearTimeout(this.timer)
    this.running = (async () => {
      // Looking for changes isn't news, nor is trying again after a failure.
      if (asked || (!this.failures && (this.status.pending || !this.status.lastSync))) this.set({ state: 'syncing' })
      try {
        do {
          this.again = false
          await this.pass()
        } while (this.again && !this.stopped)
        this.failures = 0
        this.offlineSince = null
        // Something written during the sync starts a new wait.
        this.changedAt = this.changedAt !== null && this.unsent() ? Date.now() : null
        this.set({
          state: 'idle',
          pending: this.changedAt !== null,
          lastSync: Date.now(),
          error: null,
          progress: null,
        })
      } catch (e) {
        this.failures++
        if (e instanceof IdentityClash) this.opts.onClash?.()
        // The new vault.json must be in the bucket, so the next try starts with it.
        if (e instanceof UnknownKey) this.passes = 0
        if (e instanceof Unreachable) {
          this.offlineSince ??= Date.now()
          const tell = asked || Date.now() - this.offlineSince >= (this.opts.quietMs ?? 60_000)
          this.set({ state: tell ? 'offline' : 'idle', error: tell ? e.message : null, progress: null })
        } else {
          this.offlineSince = null
          this.set({ state: 'error', error: (e as Error).message, progress: null })
        }
        throw e
      } finally {
        this.running = null
        const { pollMs = 60_000 } = this.opts
        const poll = typeof pollMs === 'function' ? pollMs() : pollMs
        this.schedule(this.failures ? this.backoff() : this.changedAt !== null ? this.settle() : poll)
      }
    })()
    return this.running
  }

  /**
   * Replaces the vault's key. The bucket gets it first, and this device starts
   * using it only once it's sure to have stayed there. So whatever goes wrong,
   * this device can still take the bucket's key like any other device would.
   */
  async replaceKey(current: string, next: string): Promise<void> {
    const made = await this.vault.prepareKey(current, next)
    // Starts from what every other device has sent, and with vault.json itself looked at.
    do {
      this.passes = 0
      await this.sync(true)
    } while (this.running)
    if (this.stopped) throw new Error('Sync stopped.')
    if (this.timer) clearTimeout(this.timer)
    // Holds off syncing, which would put the old vault.json back.
    this.running = this.swapKey(made).finally(() => {
      this.running = null
      this.passes = 0
      this.schedule(0)
    })
    await this.running
  }

  private async swapKey(made: NewKey) {
    this.set({ state: 'syncing' })
    const theirs = async () => {
      const got = await this.remote.get(HEADER_KEY)
      return got && parseHeader(new TextDecoder().decode(got.data)).mac
    }
    const clash = () =>
      new Error('Another device changed this vault’s password or key just now, so this change wasn’t made. Try again.')
    if ((await theirs()) !== this.vault.header.mac) throw clash()
    let there: string | null
    try {
      // If this fails it may have arrived all the same, so what counts is what's there afterwards.
      const failed = await this.remote.put(HEADER_KEY, new TextEncoder().encode(headerJson(made.header))).then(
        () => null,
        (e: Error) => e,
      )
      await new Promise((r) => setTimeout(r, this.opts.keyWaitMs ?? 3000))
      there = await theirs()
      if (failed && there === this.vault.header.mac) throw Object.assign(failed, { sure: true })
    } catch (e) {
      if ((e as { sure?: boolean }).sure) throw e
      throw new Error(
        'The connection dropped, so the key may or may not have been replaced. If Graphite says it was, lock the vault and unlock it with the new password. Otherwise your old password still works, and you can try again.',
      )
    }
    if (there !== made.header.mac) throw clash()
    await this.vault.useKey(made)
    this.pushedHeader = made.header.mac
  }

  private async pass() {
    const first = this.remoteHas === null
    if (first || this.passes % HEADER_EVERY === 0 || this.pushedHeader !== this.vault.header.mac)
      await this.syncHeader()
    this.passes++

    const problems: Error[] = []
    const listing = (await this.remote.list('devices/')).flatMap((it) => {
      const id = deviceOfKey(it.key)
      return id ? [{ ...it, id }] : []
    })
    for (const id of this.devices.keys()) if (!listing.some((l) => l.id === id)) this.drop(id)
    await this.vault.keepPeers(listing.map((l) => l.id))

    const refs = new Set<string>()
    let sawAll = first
    for (const item of listing) {
      if (item.etag && this.etags.get(item.id) === item.etag) {
        // Read by an earlier try that failed, so what it uses isn't in `refs`.
        sawAll = false
        continue
      }
      const got = await this.remote.get(item.key)
      if (!got) {
        sawAll = false
        continue
      }
      try {
        const m = await this.vault.decodeManifest(item.id, got.data)
        this.devices.set(item.id, {
          id: item.id,
          name: m.name,
          updated: m.updated,
          self: item.id === this.vault.deviceId,
        })
        const own = item.id === this.vault.deviceId
        if (own) {
          if (first ? m.rev > this.vault.revision() : !this.sent.has(`${m.rev}/${m.updated}`)) throw new IdentityClash()
          if (first && m.rev === this.vault.revision()) this.pushedRev = m.rev
        }
        // On the first pass everything is read, to know what's in use.
        const full = first || (!own && this.merged.get(item.id) !== m.index) ? await this.withIndex(m, problems) : m
        if (!full) {
          sawAll = false
          continue
        }
        for (const id of Vault.refs(full.files, full.index)) refs.add(id)
        if (!own) {
          const complete = await this.fetchObjects(await this.vault.missing(full), problems)
          await this.vault.merge(full)
          // Something may have been erased here just as the other device needed it again.
          if (!complete || (await this.vault.missing(full)).length) {
            sawAll = false
            continue
          }
          this.merged.set(item.id, m.index)
          await this.vault.keepIndex(item.id, m.index)
        }
        this.etags.set(item.id, item.etag)
      } catch (e) {
        if (e instanceof IdentityClash) throw e
        sawAll = false
        problems.push(e as Error)
      }
    }

    if (!this.remoteHas) {
      const has = new Set<string>()
      for (const it of await this.remote.list('objects/')) {
        const id = objectOfKey(it.key)
        if (id) has.add(id)
      }
      this.remoteHas = has
    }

    const snap = await this.vault.snapshot()
    await this.pushObjects([...snap.refs].filter((id) => !this.remoteHas!.has(id)))
    // Without its index, our manifest would be no use to anyone.
    if (snap.index && !this.remoteHas.has(snap.index)) throw new Error('This device’s list of files is missing.')
    if (snap.rev !== this.pushedRev || !listing.some((l) => l.id === this.vault.deviceId)) {
      // Everything the manifest mentions is already in the bucket by now.
      const { updated } = await this.vault.decodeManifest(this.vault.deviceId, snap.manifest)
      this.sent.add(`${snap.rev}/${updated}`)
      const { etag } = await this.remote.put(deviceKey(this.vault.deviceId), snap.manifest)
      this.etags.set(this.vault.deviceId, etag)
      this.devices.set(this.vault.deviceId, {
        id: this.vault.deviceId,
        name: this.vault.deviceName,
        updated,
        self: true,
      })
      this.pushedRev = snap.rev
      this.opts.onPushed?.(snap.rev)
    }

    if (sawAll && !problems.length) await this.collect(new Set([...refs, ...snap.refs]))
    if (problems.length) throw problems.find((e) => !(e instanceof Unreachable)) ?? problems[0]!
  }

  private async syncHeader() {
    const got = await this.remote.get(HEADER_KEY)
    if (got) {
      const h = parseHeader(new TextDecoder().decode(got.data))
      const kept = (await this.vault.adoptHeader(h)) === 'kept'
      if (!kept || h.mac === this.vault.header.mac) {
        this.pushedHeader = this.vault.header.mac
        return
      }
    } else if ((await this.remote.list('')).some((it) => !/^test-/.test(it.key) && this.remoteHas === null)) {
      if ((await this.remote.list('devices/')).length === 0)
        throw new Error(
          'That bucket already has other files in it. Set a prefix, such as “graphite”, to keep them apart.',
        )
    }
    const { header } = this.vault
    await this.remote.put(HEADER_KEY, new TextEncoder().encode(headerJson(header)))
    this.pushedHeader = header.mac
  }

  /** A manifest with everything its index lists, downloading the index if it isn't here yet. */
  private async withIndex(m: Manifest, problems: Error[]): Promise<Manifest | null> {
    if (!m.index) return m
    // If the copy here is damaged, a new download replaces it.
    const here = await this.vault.withIndex(m).catch(() => null)
    if (here) return here
    const before = problems.length
    if (await this.fetchObjects([m.index], problems)) return this.vault.withIndex(m)
    if (problems.length === before) problems.push(new Error(`The list of files from “${m.name}” is missing.`))
    return null
  }

  private async fetchObjects(ids: string[], problems: Error[]): Promise<boolean> {
    let ok = true
    await this.each(ids, async (id) => {
      const got = await this.remote.get(objectKey(id))
      if (!got) {
        ok = false
        return
      }
      try {
        await this.vault.receive(id, got.data)
        this.remoteHas?.add(id)
      } catch (e) {
        ok = false
        problems.push(e as Error)
      }
    })
    return ok
  }

  private pushObjects(ids: string[]) {
    return this.each(ids, async (id) => {
      const data = await this.vault.folder.read(objectKey(id)).catch(() => null)
      if (!data) return
      await this.remote.put(objectKey(id), data)
      this.remoteHas!.add(id)
    })
  }

  /** Runs `fn` over the items, eight at a time. */
  private async each(ids: string[], fn: (id: string) => Promise<void>) {
    let next = 0
    let done = 0
    const show = ids.length > 20
    const worker = async () => {
      while (next < ids.length) {
        if (this.stopped) throw new Error('Sync stopped.')
        await fn(ids[next++]!)
        done++
        if (show && done % 10 === 0) this.set({ state: 'syncing', progress: { done, total: ids.length } })
      }
    }
    const all = await Promise.allSettled(
      Array.from({ length: Math.min(8, ids.length) }, () =>
        worker().catch((e) => {
          next = ids.length // The others stop too.
          throw e
        }),
      ),
    )
    const failed = all.find((x) => x.status === 'rejected')
    if (failed) throw failed.reason
    if (show) this.set({ progress: null })
  }

  /** Deletes remote objects that no device has mentioned for two weeks. */
  private async collect(refs: Set<string>) {
    const unused = [...this.remoteHas!].filter((id) => !refs.has(id))
    for (const id of await this.vault.expire(unused)) {
      await this.remote.delete(objectKey(id))
      this.remoteHas!.delete(id)
    }
  }

  listDevices(): DeviceInfo[] {
    return [...this.devices.values()].sort((a, b) => b.updated - a.updated)
  }

  /** Removes a retired device's manifest. Its notes were merged long ago. */
  async forgetDevice(id: string) {
    if (id === this.vault.deviceId) throw new Error('You can’t remove the device you’re using.')
    await this.sync()
    await this.remote.delete(deviceKey(id))
    this.drop(id)
  }

  private drop(id: string) {
    this.devices.delete(id)
    this.etags.delete(id)
    this.merged.delete(id)
  }
}
