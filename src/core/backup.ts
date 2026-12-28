import { constants } from 'node:fs'
import { copyFile, link, mkdir, open, readdir, readFile, realpath, rename, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { BACKUP_MARK, isVault, writeAtomic } from './store.ts'
import type { Vault } from './vault.ts'

/** What's in a backup's mark. Backups are whole vault folders, which open like any other. */
interface Mark {
  format: 'graphite-backup'
  vault: string
  time: number
}
export interface Backup {
  path: string
  time: number
}

export class BackupStopped extends Error {}

/** Days and months to keep a backup of, counting only those that have one. */
const DAILY = 7
const MONTHLY = 6

export async function readMark(dir: string): Promise<Mark | null> {
  try {
    const m = JSON.parse(await readFile(path.join(dir, BACKUP_MARK), 'utf8'))
    return m?.format === 'graphite-backup' && typeof m.vault === 'string' && Number.isFinite(m.time) ? m : null
  } catch {
    return null
  }
}

const UNFINISHED = '.graphite-unfinished-'

/** A vault's backups in a folder, latest first. */
export async function listBackups(folder: string, vault: string): Promise<Backup[]> {
  const out: Backup[] = []
  for (const it of await readdir(folder, { withFileTypes: true })) {
    if (!it.isDirectory() || it.name.startsWith(UNFINISHED)) continue
    const dir = path.join(folder, it.name)
    const mark = await readMark(dir)
    if (mark?.vault === vault) out.push({ path: dir, time: mark.time })
  }
  return out.sort((a, b) => b.time - a.time)
}

/** Which backups to let go: all but the last one of each recent day and month. */
export function outdated(backups: Backup[]): Backup[] {
  const sorted = [...backups].sort((a, b) => b.time - a.time)
  const lastOf = (length: number, count: number) => {
    const found = new Map<string, Backup>()
    for (const b of sorted) {
      const period = new Date(b.time).toLocaleDateString('sv').slice(0, length)
      if (!found.has(period)) found.set(period, b)
    }
    return [...found.values()].slice(0, count)
  }
  const keep = new Set([...lastOf(10, DAILY), ...lastOf(7, MONTHLY)])
  return sorted.filter((b) => !keep.has(b))
}

/** Throws if backups can't go in a folder. */
export async function checkBackupFolder(folder: string, root: string): Promise<void> {
  const [to, from] = await Promise.all([realpath(folder), realpath(root)])
  if (to === from || to.startsWith(from + path.sep))
    throw new Error('That’s inside the vault’s own folder. Choose one somewhere else, ideally on another drive.')
  if (await isVault(folder))
    throw new Error('That folder is a vault itself. Choose one that holds other things, or an empty one.')
}

const isGone = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT'

/** Copies a file, and waits until it's really on the drive. */
async function copy(from: string, to: string) {
  // Some file systems can share the data until one side changes.
  await copyFile(from, to, constants.COPYFILE_FICLONE)
  const fh = await open(to, 'r+')
  await fh.sync().finally(() => fh.close())
}

/**
 * Makes a new backup in `folder`, then clears out old ones. Everything is
 * copied as it's stored, so nothing is decrypted. Objects never change, so
 * those in the last backup are shared with it where the drive can do that.
 */
export async function backUp(
  vault: Vault,
  folder: string,
  o: { now?: number; stopped?: () => boolean; inUse?: string[] } = {},
): Promise<Backup> {
  const { id } = vault.header
  const time = o.now ?? Date.now()
  const old = await listBackups(folder, id)
  const tmp = path.join(folder, UNFINISHED + vault.deviceId)
  await rm(tmp, { recursive: true, force: true })
  await mkdir(tmp, { mode: 0o700 })
  try {
    const { small, objects } = await vault.contents()
    const at = (dir: string, key: string) => path.join(dir, ...key.split('/'))
    for (const [key, data] of small) await writeAtomic(at(tmp, key), data)
    for (const dir of new Set(objects.map((k) => path.dirname(at(tmp, k))))) await mkdir(dir, { recursive: true })
    let next = 0
    const worker = async () => {
      while (next < objects.length) {
        if (o.stopped?.()) throw new BackupStopped()
        const key = objects[next++]!
        const [from, to] = [at(vault.folder.root, key), at(tmp, key)]
        try {
          const { size } = await stat(from)
          const last = old[0] && at(old[0].path, key)
          const shared =
            last &&
            (await stat(last).then(
              (s) => s.size === size,
              () => false,
            )) &&
            (await link(last, to).then(
              () => true,
              () => false,
            ))
          if (!shared) await copy(from, to)
        } catch (e) {
          // Deleted for good in the meantime.
          if (!isGone(e) || (await stat(from).catch(() => null))) throw e
        }
      }
    }
    const all = await Promise.allSettled(Array.from({ length: 8 }, worker))
    const failed = all.find((x) => x.status === 'rejected')
    if (failed) throw failed.reason
    const mark: Mark = { format: 'graphite-backup', vault: id, time }
    await writeAtomic(path.join(tmp, BACKUP_MARK), JSON.stringify(mark) + '\n')

    const d = new Date(time)
    const stamp = `${d.toLocaleDateString('sv')} ${d.toLocaleTimeString('sv').slice(0, 5).replace(':', '.')}`
    // A vault that was opened from a backup has that in its name already, and not every drive takes every character.
    const base = path
      .basename(vault.folder.root)
      .replace(/ backup \d{4}-\d\d-\d\d \d\d\.\d\d( \(\d+\))?$/, '')
      .replace(/[\\/:*?"<>|]/g, '-')
    const name = `${base} backup ${stamp}`
    const taken = new Set(await readdir(folder))
    let free = name
    for (let n = 2; taken.has(free); n++) free = `${name} (${n})`
    const done = { path: path.join(folder, free), time }
    await rename(tmp, done.path)
    // The new one is safe by now. A vault someone has opened there isn't ours to delete, whatever it says.
    for (const b of outdated([done, ...old]))
      if (!o.inUse?.includes(b.path)) await rm(b.path, { recursive: true, force: true }).catch(() => {})
    return done
  } catch (e) {
    await rm(tmp, { recursive: true, force: true }).catch(() => {})
    throw e
  }
}
