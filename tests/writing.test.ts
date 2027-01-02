import { afterAll, expect, test } from 'vitest'
import { openTasks } from '../src/core/tasks.ts'
import { Vault } from '../src/core/vault.ts'
import { datedFilter, NO_FILTER } from '../src/shared/search.ts'
import { expandTemplate } from '../src/shared/writing.ts'
import { cleanup, device, FAST, PASSWORD, tmp } from './helpers.ts'

afterAll(cleanup)
const make = async () => Vault.create(await tmp(), PASSWORD, device('a'), FAST)

test('capture serializes concurrent appends and seeds a new day only once', async () => {
  const v = await make()
  const p = 'Days/2027/01/2027-01-02.md'
  await Promise.all(['one', 'two', 'three'].map((s) => v.appendCapture(p, '# Today\n', s)))
  expect((await v.readText(p)).text).toBe('# Today\n\none\n\ntwo\n\nthree')
  await v.close()
})

test('only real unchecked items count, and offsets include properties and unicode', () => {
  const text =
    '---\n- [ ] property\n---\n📝\n\n- [x] done\n  - [ ] nested\n\n~~~\n- [ ] sample\n~~~\n\n> 1. [ ] quoted\n\n    - [ ] code'
  expect(openTasks(text)).toEqual(
    ['nested', 'quoted'].map((label) => ({ label, offset: text.indexOf('[ ] ' + label) })),
  )
})

test('task completion rejects stale offsets and leaves the rest of the note intact', async () => {
  const v = await make()
  for (const path of ['List.md', 'Templates/Recipe.md', '.hidden.md', 'Trash.md'])
    await v.create(path, '- [ ] first\n- [ ] next')
  await v.remove(['Trash.md'])
  const groups = v.tasks()
  expect(groups.map((g) => g.path)).toEqual(['List.md'])
  const { path, blob, tasks } = groups[0]!
  await expect(v.completeTask(path, blob, 0)).rejects.toThrow()
  await v.completeTask(path, blob, tasks[1]!.offset)
  expect((await v.readText(path)).text).toBe('- [ ] first\n- [x] next')
  await expect(v.completeTask(path, blob, tasks[0]!.offset)).rejects.toThrow(/changed/)
  expect(v.tasks()[0]!.tasks).toHaveLength(1)
  await v.close()
})

test('templates use local time and keep the chosen date on historical daily notes', () => {
  const now = new Date(2027, 0, 1, 9, 5)
  expect(expandTemplate('{{title}} {{time}} {{date}} {{other}}', 'Work/Meeting.md', now)).toBe(
    'Meeting 09:05 2027-01-01 {{other}}',
  )
  expect(expandTemplate('{{date}} {{time:HH:mm}}', 'Days/2024-03-03.md', now, true)).toBe('2024-03-03 09:05')
})

test('saved ranges roll across years, custom dates stay fixed', () => {
  const filter = { ...NO_FILTER, folder: 'Work', from: '2025-12-03' }
  expect(datedFilter(filter, 'week', new Date(2027, 0, 2))).toEqual({ ...filter, from: '2026-12-26' })
  expect(datedFilter(filter, 'custom')).toEqual(filter)
  expect(datedFilter(filter, '2024')).toEqual({ ...filter, from: '2024-01-01', to: '2024-12-31' })
})
