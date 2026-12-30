import { readdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { afterAll, expect, test } from 'vitest'
import { backUp } from '../src/core/backup.ts'
import { objectKey } from '../src/core/store.ts'
import { Vault } from '../src/core/vault.ts'
import { Recovery, recoverCopy } from '../src/main/recovery.ts'
import { lineDiff } from '../src/shared/diff.ts'
import { SYNC_PATH } from '../src/shared/types.ts'
import { cleanup, device, FAST, PASSWORD, tmp } from './helpers.ts'

afterAll(cleanup)

test('line comparisons preserve context, blank lines and trailing newlines', () => {
  expect(lineDiff('before\nold\n\nend', 'before\nnew\n\nend\n')).toEqual([
    { kind: 'same', text: '  before\n' },
    { kind: 'removed', text: '− old\n' },
    { kind: 'added', text: '+ new\n' },
    { kind: 'same', text: '  \n  end\n' },
    { kind: 'added', text: '+ \n' },
  ])
  expect(lineDiff('', 'new')).toEqual([{ kind: 'added', text: '+ new\n' }])
  expect(lineDiff('old', '')).toEqual([{ kind: 'removed', text: '− old\n' }])
})

test('a backup can be checked and restored without changing the original or enabling sync', async () => {
  const v = await Vault.create(await tmp(), PASSWORD, device('a'), FAST)
  const folder = await tmp()
  const dest = await tmp()
  await v.create('a.md', 'then')
  await v.create(SYNC_PATH, JSON.stringify({ enabled: true }))
  const first = await backUp(v, folder, { now: Date.now() })
  const before = await readdir(first.path, { recursive: true })
  await v.write('a.md', 'now')
  const recovery = new Recovery(v, () => folder)
  try {
    expect(await recovery.inspect(first.path, PASSWORD)).toEqual(['a.md'])
    expect(await recovery.preview('a.md')).toBe('then')
    await expect(recovery.restore(SYNC_PATH)).rejects.toThrow()
    expect(await recovery.restore('a.md')).toBe('a 2.md')
    expect((await v.readText('a.md')).text).toBe('now')
    expect((await v.readText('a 2.md')).text).toBe('then')
  } finally {
    await recovery.close()
    await v.close()
  }
  await expect(recovery.preview('a.md')).rejects.toThrow()
  await expect(recoverCopy(first.path, dest, 'incorrect')).rejects.toThrow()
  expect(await readdir(dest)).toEqual([])
  const restored = await recoverCopy(first.path, dest, PASSWORD)
  expect((await restored.readText('a.md')).text).toEqual('then')
  expect(JSON.parse((await restored.readText(SYNC_PATH)).text).enabled).toBe(false)
  await restored.close()
  expect(await readdir(first.path, { recursive: true })).toEqual(before)
})

test('an incomplete backup leaves no partial restore', async () => {
  const v = await Vault.create(await tmp(), PASSWORD, device('a'), FAST)
  const blob = await v.create('missing.md', 'missing')
  const first = await backUp(v, await tmp(), { now: Date.now() })
  await v.close()
  await rm(path.join(first.path, objectKey(blob)))
  const dest = await tmp()
  await expect(recoverCopy(first.path, dest, PASSWORD)).rejects.toThrow()
  expect(await readdir(dest)).toEqual([])
})
