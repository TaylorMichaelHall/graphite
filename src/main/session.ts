import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, stat } from 'node:fs/promises'
import { hostname } from 'node:os'
import path from 'node:path'
import * as crypto from '../core/crypto.ts'
import * as obsidian from '../core/obsidian.ts'
import { S3, testRemote, Unreachable } from '../core/s3.ts'
import { BACKUP_MARK, deviceKey, HEADER_KEY, isVault, writeAtomic } from '../core/store.ts'
import { Syncer } from '../core/sync.ts'
import { Vault } from '../core/vault.ts'
import type { Events } from '../shared/api.ts'
import { cleanFolder, dateOfDaily } from '../shared/daily.ts'
import { normalizePath } from '../shared/paths.ts'
import type { ImportResult, S3Config, Settings, SyncStatus, Workspace } from '../shared/types.ts'
import { DEFAULT_SETTINGS, DEFAULT_WORKSPACE, SETTINGS_PATH, SYNC_PATH, WORKSPACE_PATH } from '../shared/types.ts'
import { Backups } from './backups.ts'
import type { Config, KnownVault } from './config.ts'
import { Recovery, recoverCopy } from './recovery.ts'

type Send = <K extends keyof Events>(name: K, value: Events[K]) => void
type SyncFile = S3Config & { enabled: boolean }

const OFF: SyncStatus = { state: 'off', pending: false, lastSync: null, progress: null, error: null }

/** An unlocked vault, along with its sync and preferences. */
export class Session {
  readonly recovery: Recovery
  readonly backups: Backups
  private syncer: Syncer | null = null
  private abort: AbortController | null = null
  private syncKey = ''
  /** Whether someone is using the app. With nobody there, it looks for changes less often. */
  inUse = () => true

  private constructor(
    readonly vault: Vault,
    private entry: KnownVault,
    private config: Config,
    private send: Send,
  ) {
    this.recovery = new Recovery(vault, () => this.backups.status().folder)
    vault.on('change', this.onChange)
    this.backups = new Backups(vault, entry, config, (s) => send('backup', s))
  }

  static async create(dir: string, password: string, config: Config, send: Send) {
    // Create first with a throwaway entry, since the vault id isn't known yet.
    const v = config.claim(dir, 'new')
    const vault = await Vault.create(dir, password, { deviceId: v.deviceId, deviceName: hostname() }).catch((e) => {
      config.remove(dir)
      throw e
    })
    v.id = vault.header.id
    await config.save()
    return new Session(vault, v, config, send)
  }

  static async recover(source: string, parent: string, password: string, config: Config, send: Send) {
    const vault = await recoverCopy(source, parent, password)
    const entry = config.claim(vault.folder.root, 'new')
    entry.id = vault.header.id
    entry.deviceId = vault.deviceId
    await config.save()
    return new Session(vault, entry, config, send)
  }

  static async open(dir: string, password: string, config: Config, send: Send) {
    const raw = await readFile(path.join(dir, HEADER_KEY), 'utf8').catch(() => {
      throw new Error('There’s no vault in that folder any more.')
    })
    const v = config.claim(dir, crypto.parseHeader(raw).id)
    let vault = await Vault.open(dir, password, { deviceId: v.deviceId, deviceName: hostname() })
    if (vault.revision() < v.pushedRev) {
      // The folder is older than what we last uploaded, so it came from a
      // backup. Take a new identity so our edits merge instead of competing.
      await vault.close()
      config.renew(v)
      vault = await Vault.open(dir, password, { deviceId: v.deviceId, deviceName: hostname() })
    }
    // Whoever opens a backup makes it a vault of its own, which is never cleared out.
    await rm(path.join(dir, BACKUP_MARK), { force: true })
    await config.save()
    const s = new Session(vault, v, config, send)
    await s.startSync()
    // Catch up before the window opens, so it returns to the note last viewed
    // on any device. Offline, or with a lot to fetch, carry on after a moment.
    if (s.syncer) await Promise.race([s.syncer.sync().catch(() => {}), new Promise((r) => setTimeout(r, 3000))])
    return s
  }

  /** Sets up a vault on this computer from a bucket another device syncs to. */
  static async clone(dir: string, password: string, cfg: S3Config, config: Config, send: Send) {
    if (existsSync(dir) && (await readdir(dir)).length) throw new Error('Choose an empty folder.')
    const remote = new S3(cfg)
    const header = await remote.get(HEADER_KEY)
    if (!header) throw new Error('There’s no vault in that bucket. Check the bucket and prefix.')
    await crypto.ready()
    crypto.wipe(crypto.openHeader(crypto.parseHeader(new TextDecoder().decode(header.data)), password))
    await mkdir(dir, { recursive: true })
    let s: Session | null = null
    try {
      await writeAtomic(path.join(dir, HEADER_KEY), header.data)
      s = await Session.open(dir, password, config, send)
      await s.useSync(cfg)
      // What's downloaded is kept, so each try carries on from the last. If the
      // connection stays bad, open anyway: the rest arrives once it's back.
      for (let i = 1; i <= 5; i++) {
        try {
          await s.syncNow(false)
          break
        } catch (e) {
          if (!(e instanceof Unreachable)) throw e
          if (i < 5) await new Promise((r) => setTimeout(r, 2000))
        }
      }
      return s
    } catch (e) {
      await s?.close(false)
      // It may have introduced itself to the others already.
      if (s) await remote.delete(deviceKey(s.entry.deviceId)).catch(() => {})
      config.remove(dir)
      await config.save()
      // The folder was empty, so everything in these places is ours.
      for (const n of [HEADER_KEY, 'devices', 'objects']) await rm(path.join(dir, n), { recursive: true, force: true })
      throw e
    }
  }

  async close(finalSync: boolean) {
    const backedUp = this.backups.close()
    if (finalSync && this.syncer?.unsent()) {
      await Promise.race([this.syncer.sync().catch(() => {}), new Promise((r) => setTimeout(r, 6000))])
    }
    await this.stopSync()
    await this.recovery.close().catch(() => {})
    await backedUp
    await this.vault.close()
  }

  private onChange = (paths: string[]) => {
    this.send('files', paths)
    if (paths.includes(SETTINGS_PATH))
      void this.settings()
        .then((s) => this.send('settings', s))
        .catch(() => {})
    if (paths.includes(SYNC_PATH)) void this.startSync().catch(() => {})
  }

  // ---- preferences, stored as ordinary files in the vault

  private async readJson<T extends object>(file: string, defaults: T): Promise<T> {
    if (!this.vault.exists(file)) return { ...defaults }
    try {
      return { ...defaults, ...JSON.parse((await this.vault.readText(file)).text) }
    } catch {
      return { ...defaults }
    }
  }

  settings = () => this.readJson<Settings>(SETTINGS_PATH, DEFAULT_SETTINGS)
  workspace = () => this.readJson<Workspace>(WORKSPACE_PATH, DEFAULT_WORKSPACE)

  async setSettings(patch: Partial<Settings>): Promise<Settings> {
    const next = { ...(await this.settings()), ...patch }
    await this.vault.write(SETTINGS_PATH, JSON.stringify(next, null, 2))
    return next
  }

  async setWorkspace(w: Workspace) {
    await this.vault.write(WORKSPACE_PATH, JSON.stringify(w, null, 2))
  }

  // ---- sync

  async syncConfig(): Promise<SyncFile | null> {
    if (!this.vault.exists(SYNC_PATH)) return null
    return this.readJson<SyncFile>(SYNC_PATH, {
      enabled: false,
      endpoint: '',
      region: '',
      bucket: '',
      prefix: '',
      accessKeyId: '',
      secretAccessKey: '',
    })
  }

  private async startSync(): Promise<void> {
    const cfg = await this.syncConfig()
    const key = cfg?.enabled ? JSON.stringify(cfg) : ''
    if (key === this.syncKey) return
    this.syncKey = key
    // Not awaited: this can be called from inside the sync it replaces.
    void this.stopSync()
    if (!cfg?.enabled) return this.send('sync', OFF)
    const abort = new AbortController()
    let syncer: Syncer
    try {
      syncer = new Syncer(this.vault, new S3(cfg, abort.signal), {
        pollMs: () => (this.inUse() ? 60_000 : 300_000),
        onPushed: (rev) => {
          this.entry.pushedRev = rev
          void this.config.save()
        },
        onClash: () => {
          this.config.renew(this.entry)
          void this.config.save()
        },
      })
    } catch (e) {
      return this.send('sync', { ...OFF, state: 'error', error: (e as Error).message })
    }
    this.abort = abort
    this.syncer = syncer
    syncer.on('status', (s) => this.syncer === syncer && this.send('sync', s))
    syncer.start()
  }

  private async stopSync() {
    const { syncer, abort } = this
    this.syncer = null
    this.abort = null
    const done = syncer?.stop()
    abort?.abort()
    await done
  }

  status = (): SyncStatus => this.syncer?.status ?? OFF

  wake = () => this.syncer?.wake()

  async syncNow(asked = true) {
    if (!this.syncer) throw new Error('Set up sync first.')
    await this.syncer.sync(asked)
  }

  async useSync(cfg: S3Config) {
    const clean = Object.fromEntries(Object.entries(cfg).map(([k, v]) => [k, String(v).trim()])) as unknown as S3Config
    const remote = new S3(clean)
    await testRemote(remote)
    const there = await remote.get(HEADER_KEY)
    if (there && crypto.parseHeader(new TextDecoder().decode(there.data)).id !== this.vault.header.id)
      throw new Error(
        'That bucket holds a different vault. Use another prefix, or open that vault from the start screen.',
      )
    await this.vault.write(SYNC_PATH, JSON.stringify({ ...clean, enabled: true }, null, 2))
    await this.startSync()
  }

  async stopUsingSync() {
    const cfg = await this.syncConfig()
    // Stop first, so this device's choice isn't sent to the others.
    await this.stopSync()
    this.syncKey = ''
    if (cfg) await this.vault.write(SYNC_PATH, JSON.stringify({ ...cfg, enabled: false }, null, 2))
    this.send('sync', OFF)
  }

  /** Changes the password and the key, in the bucket too if this device syncs. */
  async replaceKey(current: string, next: string) {
    if (this.syncer) return this.syncer.replaceKey(current, next)
    if ((await this.syncConfig())?.enabled) throw new Error('Sync isn’t working. Fix that first, under Sync.')
    await this.vault.useKey(await this.vault.prepareKey(current, next))
  }

  devices = () => this.syncer?.listDevices() ?? []
  forgetDevice = (id: string) => this.syncer?.forgetDevice(id)

  deviceName(id: string): string {
    if (id === this.vault.deviceId) return 'This device'
    return this.devices().find((d) => d.id === id)?.name ?? 'Another device'
  }

  // ---- import

  async importFrom(dir: string): Promise<ImportResult> {
    if (await isVault(dir))
      throw new Error('That folder is an encrypted Graphite vault. Open it from the vault menu instead.')
    const { files, empty, failed, settings, otherFormat } = await obsidian.plan(dir)
    const before = new Set(this.vault.paths())
    const now = await this.settings()
    // Don't move daily notes somewhere else if there's already a journal here.
    const started = [...before].some((p) => dateOfDaily(now, p))
    const takeDaily =
      settings.dailyFolder !== undefined &&
      (!started ||
        (cleanFolder(now.dailyFolder) === settings.dailyFolder &&
          (settings.dailyFormat ?? now.dailyFormat) === now.dailyFormat))
    const result: ImportResult = {
      added: 0,
      skipped: 0,
      failed,
      dailyFolder: settings.dailyFolder ?? null,
      keptFolder: takeDaily || settings.dailyFolder === undefined ? null : now.dailyFolder,
      otherFormat:
        otherFormat ?? (!takeDaily && settings.dailyFormat !== now.dailyFormat ? (settings.dailyFormat ?? null) : null),
    }
    try {
      for (let i = 0; i < files.length; ) {
        const batch: { path: string; data: Uint8Array; time: number }[] = []
        let bytes = 0
        while (i < files.length && batch.length < 64 && bytes < 64e6) {
          const p = files[i++]!
          try {
            const file = path.join(dir, p)
            const [data, info] = await Promise.all([readFile(file), stat(file)])
            bytes += data.length
            batch.push({ path: p, data, time: info.mtimeMs })
          } catch {
            result.failed.push(p)
          }
        }
        const r = await this.vault.addMany(batch)
        result.added += r.added
        result.skipped += r.skipped
        this.send('progress', { label: 'Importing', done: i, total: files.length })
      }
      // A hidden .keep file is how the vault remembers an empty folder.
      const have = this.vault.paths()
      const missing = empty.filter((d) => !have.some((p) => p.startsWith(normalizePath(d) + '/')))
      await this.vault.addMany(missing.map((d) => ({ path: `${d}/.keep`, data: new Uint8Array() })))
    } finally {
      this.send('progress', null)
    }
    if (!takeDaily) {
      delete settings.dailyFolder
      delete settings.dailyFormat
      delete settings.dailyTemplate
    }
    if (Object.keys(settings).length) await this.setSettings(settings)
    return result
  }
}

export async function checkFolder(dir: string): Promise<{ path: string; kind: 'vault' | 'new' }> {
  if (existsSync(path.join(dir, HEADER_KEY))) return { path: dir, kind: 'vault' }
  const s = await stat(dir).catch(() => null)
  if (s?.isDirectory() && (await readdir(dir)).length) {
    let sub = path.join(dir, 'Graphite')
    for (let n = 2; existsSync(sub) && !existsSync(path.join(sub, HEADER_KEY)); n++)
      sub = path.join(dir, `Graphite ${n}`)
    return { path: sub, kind: existsSync(sub) ? 'vault' : 'new' }
  }
  return { path: dir, kind: 'new' }
}
