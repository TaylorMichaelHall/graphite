import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterAll, expect, test } from 'vitest'
import { BackupStopped, backUp, checkBackupFolder, listBackups, outdated } from '../src/core/backup.ts'
import { BACKUP_MARK } from '../src/core/store.ts'
import { Vault } from '../src/core/vault.ts'
import { cleanup, contents, device, FAST, PASSWORD, tmp } from './helpers.ts'

afterAll(cleanup)
const make = async () => Vault.create(path.join(await tmp(), 'Journal'), PASSWORD, device('a'), FAST)
const at = (day: number, hour = 12, month = 0) => new Date(2026, month, day, hour).getTime()

test('a backup opens like the vault did, and shares what didn’t change with the last', async () => {
  const v = await make()
  const folder = await tmp()
  await v.create('a.md', 'one')
  const first = await backUp(v, folder, { now: at(1) })
  expect(path.basename(first.path)).toBe('Journal backup 2026-01-01 12.00')
  const [object] = (await v.contents()).objects
  await v.saveText('a.md', 'two', null)
  await v.create('b.md', 'new')
  const second = await backUp(v, folder, { now: at(2) })
  const inode = async (b: { path: string }) => (await stat(path.join(b.path, object!))).ino
  expect(await inode(first)).toBe(await inode(second))
  // Never with the vault itself, so damage to one doesn't reach the other.
  expect((await stat(path.join(v.folder.root, object!))).ino).not.toBe(await inode(first))

  const old = await Vault.open(first.path, PASSWORD, device('b'))
  expect(await contents(old)).toEqual({ 'a.md': 'one' })
  // Using one backup leaves the others as they were.
  await old.create('c.md', 'three')
  await old.erase(['a.md'])
  await old.close()
  const now = await Vault.open(second.path, PASSWORD, device('c'))
  expect(await contents(now)).toEqual(await contents(v))
  // The mark isn't part of the vault, so a backup of a backup doesn't get the old one.
  expect((await now.contents()).small.has(BACKUP_MARK)).toBe(false)
  await now.close()
  await v.close()
})

test('keeps the last backup of each of 7 days and 6 months', () => {
  const all = [
    ...Array.from({ length: 200 }, (_, i) => at(1 + i)),
    at(200, 9), // earlier the same day
  ].map((time) => ({ path: String(time), time }))
  const gone = new Set(outdated(all))
  const kept = all.filter((b) => !gone.has(b)).map((b) => new Date(b.time).toLocaleString('sv').slice(0, 13))
  expect(kept).toEqual([
    '2026-02-28 12',
    '2026-03-31 12',
    '2026-04-30 12',
    '2026-05-31 12',
    '2026-06-30 12',
    ...[13, 14, 15, 16, 17, 18, 19].map((d) => `2026-07-${d} 12`),
  ])
  expect(outdated([])).toEqual([])
})

test('clears out only its own old backups', async () => {
  const [v, w] = [await make(), await make()]
  const folder = await tmp()
  await mkdir(path.join(folder, 'Journal backup 2020-01-01 12.00'))
  await writeFile(path.join(folder, 'photo.jpg'), 'x')
  const other = await backUp(w, folder, { now: at(1, 8) })
  const opened = await backUp(v, folder, { now: at(1, 9) })
  await rm(path.join(opened.path, BACKUP_MARK)) // as opening it does
  const inUse = await backUp(v, folder, { now: at(1, 10) })
  const old = await backUp(v, folder, { now: at(1, 11), inUse: [inUse.path] })
  const last = await backUp(v, folder, { now: at(1, 12), inUse: [inUse.path] })
  expect((await readdir(folder)).sort()).toEqual(
    [
      'Journal backup 2020-01-01 12.00',
      'photo.jpg',
      ...[other, opened, inUse, last].map((b) => path.basename(b.path)),
    ].sort(),
  )
  expect((await readdir(folder)).includes(path.basename(old.path))).toBe(false)
  await v.close()
  await w.close()
})

test('stopping or failing leaves the earlier backups and nothing half done', async () => {
  const v = await make()
  const folder = await tmp()
  await v.create('a.md', 'one')
  const first = await backUp(v, folder, { now: at(1) })
  await expect(backUp(v, folder, { now: at(1, 13), stopped: () => true })).rejects.toThrow(BackupStopped)
  expect(await readdir(folder)).toEqual([path.basename(first.path)])
  // Two in the same minute don't collide.
  await backUp(v, folder, { now: at(1), inUse: [first.path] })
  expect(await listBackups(folder, v.header.id)).toHaveLength(2)
  await expect(backUp(v, path.join(folder, 'missing'))).rejects.toThrow('ENOENT')
  await v.close()
})

test('refuses folders inside a vault', async () => {
  const v = await make()
  await expect(checkBackupFolder(v.folder.root, v.folder.root)).rejects.toThrow('inside the vault')
  await expect(checkBackupFolder(path.join(v.folder.root, 'devices'), v.folder.root)).rejects.toThrow(
    'inside the vault',
  )
  const w = await make()
  await expect(checkBackupFolder(w.folder.root, v.folder.root)).rejects.toThrow('a vault itself')
  await checkBackupFolder(path.dirname(v.folder.root), v.folder.root)
  await v.close()
  await w.close()
})
