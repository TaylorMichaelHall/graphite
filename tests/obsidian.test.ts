import { mkdir, symlink, utimes, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterAll, expect, test } from 'vitest'
import { findVaults, plan } from '../src/core/obsidian.ts'
import { Config } from '../src/main/config.ts'
import { Session } from '../src/main/session.ts'
import { cleanup, contents, tmp } from './helpers.ts'

afterAll(cleanup)
async function tree(files: Record<string, string>) {
  const dir = await tmp()
  for (const [p, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, p)), { recursive: true })
    await writeFile(path.join(dir, p), text)
  }
  return dir
}

test('finds vaults, including Flatpak’s, and skips missing ones', async () => {
  const v = await tree({ 'a.md': '' })
  const home = await tree({
    'cfg/obsidian/obsidian.json': JSON.stringify({ vaults: { x: { path: '/gone', ts: 9 } } }),
    '.var/app/md.obsidian.Obsidian/config/obsidian/obsidian.json': JSON.stringify({
      vaults: { y: { path: v, ts: 1 } },
    }),
  })
  expect(await findVaults(home, path.join(home, 'cfg'))).toEqual([{ path: v, name: path.basename(v) }])
  expect(await findVaults('/none', '/none')).toEqual([])
})

async function session() {
  return Session.create(path.join(await tmp(), 'v'), 'password', new Config(path.join(await tmp(), 'c.json')), () => {})
}

test('keeps a plain folder’s tree exactly', async () => {
  const files = {
    'top.md': 'top',
    'a/one.md': 'one',
    'a/b/c/d/deep note.md': 'deep, see [[one]]',
    'a/b/one.md': 'same name, other folder',
    'Zoë & co/日記/メモ.md': 'unicode',
    '2024/03/05-03-2024.md': 'dated',
    'a/pic.png': 'png',
    'a/b/vault.json': '{}',
    'a/.hidden/x.md': 'no',
  }
  const src = await tree(files)
  await mkdir(path.join(src, 'a/nothing/here'), { recursive: true })
  await symlink(src, path.join(src, 'a/loop'))
  await symlink(await tree({ 'l.md': 'linked' }), path.join(src, 'linked'))
  await symlink('/gone', path.join(src, 'broken.md'))
  // An encrypted vault made inside the notes folder isn't notes.
  const inner = await Session.create(
    path.join(src, 'Graphite'),
    'password',
    new Config(path.join(await tmp(), 'c.json')),
    () => {},
  )
  await inner.close(false)

  const s = await session()
  const { 'a/.hidden/x.md': _, ...want } = files
  expect(await s.importFrom(src)).toEqual({
    added: 9,
    skipped: 0,
    failed: ['broken.md'],
    dailyFolder: null,
    keptFolder: null,
    otherFormat: null,
  })
  const all = { ...want, 'linked/l.md': 'linked' }
  const shown = () =>
    s.vault
      .paths()
      .filter((p) => !p.split('/').some((x) => x.startsWith('.')))
      .sort()
  expect(shown()).toEqual(Object.keys(all).sort())
  const got = await contents(s.vault)
  for (const [p, text] of Object.entries(all)) if (p.endsWith('.md')) expect(got[p]).toBe(text)
  expect(s.vault.paths()).toContain('a/nothing/here/.keep')

  const before = s.vault.paths().sort()
  expect(await s.importFrom(src)).toMatchObject({ added: 0, skipped: 9 })
  expect(s.vault.paths().sort()).toEqual(before)
  await expect(s.importFrom(path.join(src, 'Graphite'))).rejects.toThrow('encrypted')
  await s.close(false)
})

test('takes over Obsidian’s settings without moving anything', async () => {
  const src = await tree({
    '.obsidian/daily-notes.json': '{"folder":"Journal/","format":"YYYY/DD-MM-YYYY","template":"Templates/Day"}',
    '.obsidian/app.json': '{"attachmentFolderPath":"Files"}',
    'Journal/2024/05-03-2024.md': 'spring',
    'Templates/Day.md': '# {{date}}',
  })
  const when = new Date(2024, 2, 5, 12)
  await utimes(path.join(src, 'Journal/2024/05-03-2024.md'), when, when)
  const s = await session()
  expect(await s.importFrom(src)).toEqual({
    added: 2,
    skipped: 0,
    failed: [],
    dailyFolder: 'Journal',
    keptFolder: null,
    otherFormat: null,
  })
  expect(s.vault.list().find((f) => f.path === 'Journal/2024/05-03-2024.md')!.time).toBe(when.getTime())
  expect(await s.settings()).toMatchObject({
    dailyFolder: 'Journal',
    dailyFormat: 'YYYY/DD-MM-YYYY',
    dailyTemplate: 'Templates/Day.md',
    attachmentsFolder: 'Files',
  })

  // A journal already under way keeps its folder.
  const other = await tree({ '.obsidian/daily-notes.json': '{"folder":"Diary"}', 'Diary/2020-01-01.md': 'x' })
  expect(await s.importFrom(other)).toMatchObject({
    dailyFolder: 'Diary',
    keptFolder: 'Journal',
    otherFormat: 'YYYY-MM-DD',
  })
  expect(await s.settings()).toMatchObject({ dailyFolder: 'Journal', dailyFormat: 'YYYY/DD-MM-YYYY' })
  // Weeks alone don't say which day it is.
  expect(await plan(await tree({ '.obsidian/daily-notes.json': '{"format":"gggg-[W]ww"}' }))).toMatchObject({
    otherFormat: 'gggg-[W]ww',
    settings: { dailyFolder: '' },
  })
  await s.close(false)
})

test('daily notes at the top level are recognized without settings', async () => {
  expect((await plan(await tree({ '.obsidian/app.json': '{}', '2024-03-05.md': 'x' }))).settings.dailyFolder).toBe('')
  expect((await plan(await tree({ '2024-03-05.md': 'x' }))).settings).toEqual({})
})
