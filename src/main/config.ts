import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { writeAtomic } from '../core/store.ts'

/**
 * The one file kept outside a vault. It only says where your vaults
 * and their backups are, and how this computer identifies itself to them; it holds no notes, names or keys.
 */
export interface KnownVault {
  path: string
  id: string
  deviceId: string
  host: string
  /** Last revision this device uploaded, to notice a vault restored from a backup. */
  pushedRev: number
  /** Where this computer keeps its backups of the vault. */
  backup?: {
    folder: string
    /** When that was chosen. */
    since: number
    /** When the folder last had everything in it. */
    last: number | null
    /** The latest backup's own time, and what the vault was like then. */
    made: number | null
    state: string
  }
}

interface ConfigFile {
  vaults: KnownVault[]
  window?: { x?: number; y?: number; width: number; height: number; maximized: boolean }
}

export const newDeviceId = () => randomBytes(8).toString('hex')

export class Config {
  data: ConfigFile = { vaults: [] }
  private queue: Promise<void> = Promise.resolve()

  constructor(readonly file: string) {
    try {
      const d = JSON.parse(readFileSync(file, 'utf8'))
      if (Array.isArray(d.vaults)) this.data = d
    } catch {
      // Missing or damaged: start fresh. Vaults themselves aren't affected.
    }
  }

  save(): Promise<void> {
    this.queue = this.queue
      .then(() => writeAtomic(this.file, JSON.stringify(this.data, null, 2) + '\n'))
      .catch((e) => {
        console.error('Couldn’t save vault list:', e.message)
      })
    return this.queue
  }

  find(path: string) {
    return this.data.vaults.find((v) => v.path === path)
  }

  /** This computer's entry for a vault, following it if the folder was moved. */
  claim(path: string, id: string): KnownVault {
    const { vaults } = this.data
    let v = vaults.find((x) => x.path === path && x.id === id)
    if (!v) {
      const moved = vaults.find((x) => x.id === id && !existsSync(x.path))
      v = moved ?? { path, id, deviceId: newDeviceId(), host: hostname(), pushedRev: -1 }
    }
    v.path = path
    if (v.host !== hostname()) this.renew(v)
    this.data.vaults = [v, ...vaults.filter((x) => x !== v && x.path !== path)]
    return v
  }

  renew(v: KnownVault) {
    v.deviceId = newDeviceId()
    v.host = hostname()
    v.pushedRev = -1
  }

  remove(path: string) {
    this.data.vaults = this.data.vaults.filter((v) => v.path !== path)
  }
}
