import { stat } from 'node:fs/promises'
import { BackupStopped, backUp, checkBackupFolder, listBackups } from '../core/backup.ts'
import type { Vault } from '../core/vault.ts'
import type { BackupStatus } from '../shared/types.ts'
import type { Config, KnownVault } from './config.ts'

const HOUR = 3600_000
/** A bit under a day, so unlocking slightly earlier than yesterday still makes one. */
const EVERY = 20 * HOUR
const LATE = 7 * 24 * HOUR

function explain(e: NodeJS.ErrnoException): string {
  if (e.code === 'ENOENT') return 'The folder isn’t there. If it’s on another drive, connect it.'
  if (e.code === 'ENOSPC' || e.code === 'EDQUOT') return 'There isn’t enough space left there.'
  if (e.code === 'EACCES' || e.code === 'EPERM' || e.code === 'EROFS') return 'Graphite isn’t allowed to write there.'
  return e.message
}

/** Keeps daily backups of an unlocked vault in a folder chosen on this computer. */
export class Backups {
  private running: Promise<void> | null = null
  private stopping = false
  private closed = false
  private error: string | null = null
  private timers: NodeJS.Timeout[]

  constructor(
    private vault: Vault,
    private entry: KnownVault,
    private config: Config,
    private changed: (s: BackupStatus) => void,
  ) {
    const check = () => {
      const b = this.entry.backup
      const age = b?.last ? Date.now() - b.last : Infinity
      if (b && (age > EVERY || age < 0)) void this.run()
    }
    this.timers = [setTimeout(check, 10_000), setInterval(check, HOUR / 6)]
  }

  status(): BackupStatus {
    const b = this.entry.backup
    return {
      folder: b?.folder ?? null,
      last: b?.last ?? null,
      running: !!this.running,
      error: this.error,
      late: !!b && !!this.error && Date.now() - (b.last ?? b.since) > LATE,
    }
  }

  /** Backs up now, unless the latest backup already has everything. */
  run(): Promise<void> {
    if (this.running) return this.running
    const b = this.entry.backup
    if (!b || this.stopping || this.closed) return Promise.resolve()
    const work = async () => {
      try {
        const now = Date.now()
        // The header has its own number, since a new password doesn't change any file.
        const state = [this.vault.deviceId, this.vault.revision(), this.vault.header.revision].join('/')
        await stat(b.folder)
        await checkBackupFolder(b.folder, this.vault.folder.root)
        const latest = (await listBackups(b.folder, this.vault.header.id))[0]
        if (!latest || latest.time !== b.made || state !== b.state) {
          const inUse = this.config.data.vaults.map((v) => v.path)
          const made = await backUp(this.vault, b.folder, { now, stopped: () => this.stopping || this.closed, inUse })
          b.made = made.time
          b.state = state
        }
        b.last = now
        this.error = null
        await this.config.save()
      } catch (e) {
        if (!(e instanceof BackupStopped)) this.error = explain(e as NodeJS.ErrnoException)
      }
    }
    this.running = work().finally(() => {
      this.running = null
      if (!this.stopping && !this.closed) this.changed(this.status())
    })
    this.changed(this.status())
    return this.running
  }

  /** Starts backing up to a folder, or stops with null. Backups already made stay where they are. */
  async use(folder: string | null): Promise<void> {
    if (folder) await checkBackupFolder(folder, this.vault.folder.root)
    this.stopping = true
    await this.running
    this.stopping = false
    this.error = null
    if (folder) this.entry.backup = { folder, since: Date.now(), last: null, made: null, state: '' }
    else delete this.entry.backup
    await this.config.save()
    if (folder) void this.run()
    else this.changed(this.status())
  }

  /** An unfinished backup is dropped, and made again next time. */
  async close(): Promise<void> {
    this.closed = true
    for (const t of this.timers) clearTimeout(t)
    await this.running
  }
}
