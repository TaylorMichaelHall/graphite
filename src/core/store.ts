import { randomBytes } from 'node:crypto'
import type { Dirent } from 'node:fs'
import { mkdir, open, readdir, readFile, rename, rm, stat } from 'node:fs/promises'
import path from 'node:path'

/** Writes a file so that a crash leaves either the old version or the new one, never half of it. */
export async function writeAtomic(file: string, data: Uint8Array | string): Promise<void> {
  const dir = path.dirname(file)
  await mkdir(dir, { recursive: true })
  const tmp = path.join(dir, `.tmp-${randomBytes(6).toString('hex')}`)
  try {
    const fh = await open(tmp, 'wx', 0o600)
    try {
      await fh.writeFile(data)
      await fh.sync()
    } finally {
      await fh.close()
    }
    await rename(tmp, file)
  } catch (e) {
    await rm(tmp, { force: true })
    throw e
  }
  try {
    const dh = await open(dir, 'r')
    await dh.sync().finally(() => dh.close())
  } catch {
    // Windows can't sync directories.
  }
}

export const objectKey = (id: string) => `objects/${id.slice(0, 2)}/${id.slice(2)}.gph`
export const deviceKey = (id: string) => `devices/${id}.gph`
export const HEADER_KEY = 'vault.json'
/** A vault.json with a new master key, waiting for someone to type its password. Never in the bucket. */
export const NEXT_HEADER_KEY = 'vault.next.json'

export function objectOfKey(key: string): string | null {
  const m = key.match(/^objects\/([0-9a-f]{2})\/([0-9a-f]{62})\.gph$/)
  return m ? m[1]! + m[2]! : null
}

export function deviceOfKey(key: string): string | null {
  return key.match(/^devices\/([0-9a-f]{8,32})\.gph$/)?.[1] ?? null
}

/**
 * Marks a vault folder as a backup, until someone opens it: from then on it's a
 * vault with changes of its own, and clearing out old backups leaves it alone.
 */
export const BACKUP_MARK = 'backup.json'

/** Whether a folder is an encrypted vault, not just one with a file called vault.json in it. */
export async function isVault(dir: string): Promise<boolean> {
  const inside = (p: string) => readdir(path.join(dir, p)).catch(() => [] as string[])
  return (await inside('')).includes(HEADER_KEY) && (await inside('devices')).some((n) => deviceOfKey(`devices/${n}`))
}

export interface Stored {
  key: string
  size: number
  time: number
}

/** The vault folder. It has exactly the same layout as the S3 bucket. */
export class Folder {
  constructor(readonly root: string) {}

  private at(key: string) {
    return path.join(this.root, ...key.split('/'))
  }

  read(key: string): Promise<Buffer> {
    return readFile(this.at(key))
  }

  write(key: string, data: Uint8Array | string): Promise<void> {
    return writeAtomic(this.at(key), data)
  }

  async has(key: string): Promise<boolean> {
    return stat(this.at(key)).then(
      (s) => s.isFile(),
      () => false,
    )
  }

  remove(key: string): Promise<void> {
    return rm(this.at(key), { force: true })
  }

  async list(prefix = ''): Promise<Stored[]> {
    const out: Stored[] = []
    const walk = async (rel: string): Promise<void> => {
      let items: Dirent[]
      try {
        items = await readdir(this.at(rel || '.'), { withFileTypes: true })
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return
        throw e
      }
      await Promise.all(
        items.map(async (it) => {
          const key = rel ? `${rel}/${it.name}` : it.name
          if (it.isDirectory()) return walk(key)
          if (!it.isFile()) return
          const s = await stat(this.at(key)).catch(() => null)
          if (s) out.push({ key, size: s.size, time: s.mtimeMs })
        }),
      )
    }
    await walk(prefix.replace(/\/$/, ''))
    return out.sort((a, b) => (a.key < b.key ? -1 : 1))
  }
}
