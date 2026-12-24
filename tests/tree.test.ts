import { expect, test } from 'vitest'
import type { RowOptions } from '../src/shared/tree.ts'
import { treeRows } from '../src/shared/tree.ts'
import type { FileInfo } from '../src/shared/types.ts'

const info = (path: string, time = 0) => ({ path, time }) as FileInfo
const base: RowOptions = {
  expanded: [],
  hidden: false,
  sort: 'name',
  newestDaysFirst: true,
  daily: { dailyFolder: 'daily', dailyFormat: 'YYYY-MM-DD' },
}
const keys = (list: FileInfo[], o: Partial<RowOptions> = {}) => treeRows(list, { ...base, ...o }).map((r) => r.key)

const files = [info('b.md', 3), info('a 10.md', 1), info('a 2.md', 2), info('zed/x.md'), info('Alpha/y.md')]

test('folders come first, and names sort the way people count', () => {
  expect(keys(files)).toEqual(['Alpha/', 'zed/', 'a 2.md', 'a 10.md', 'b.md'])
  expect(keys(files, { sort: 'name-desc' })).toEqual(['zed/', 'Alpha/', 'b.md', 'a 10.md', 'a 2.md'])
})

test('sorting by time leaves folders by name', () => {
  expect(keys(files, { sort: 'newest' })).toEqual(['Alpha/', 'zed/', 'b.md', 'a 2.md', 'a 10.md'])
  expect(keys(files, { sort: 'oldest' })).toEqual(['Alpha/', 'zed/', 'a 10.md', 'a 2.md', 'b.md'])
})

test('days and year folders list newest first until that is turned off', () => {
  const days = ['daily/2024/2024-01-01.md', 'daily/2025/2025-01-01.md', 'daily/2025/2025-02-01.md']
  const list = [...days, 'daily/2026-12-01.md', 'daily/2026-12-02.md', 'daily/ideas.md'].map((p) => info(p))
  const expanded = ['daily', 'daily/2025']
  expect(keys(list, { expanded })).toEqual([
    'daily/',
    'daily/2025/',
    'daily/2025/2025-02-01.md',
    'daily/2025/2025-01-01.md',
    'daily/2024/',
    'daily/2026-12-02.md',
    'daily/2026-12-01.md',
    'daily/ideas.md',
  ])
  expect(keys(list, { expanded, newestDaysFirst: false })).toEqual([
    'daily/',
    'daily/2024/',
    'daily/2025/',
    'daily/2025/2025-01-01.md',
    'daily/2025/2025-02-01.md',
    'daily/2026-12-01.md',
    'daily/2026-12-02.md',
    'daily/ideas.md',
  ])
})

test('empty folders show, and hidden files only when asked', () => {
  const list = [info('empty/.keep'), info('.obsidian/app.json'), info('.obsidian/.keep')]
  expect(keys(list)).toEqual(['empty/'])
  expect(keys(list, { hidden: true, expanded: ['.obsidian'] })).toEqual(['.obsidian/', '.obsidian/app.json', 'empty/'])
})

test('thousands of notes list quickly', () => {
  const list: FileInfo[] = []
  for (let y = 2000; y < 2020; y++)
    for (let d = 0; d < 365; d++) {
      const iso = new Date(Date.UTC(y, 0, 1 + d)).toISOString().slice(0, 10)
      list.push(info(`daily/${y}/${iso}.md`))
    }
  const expanded = ['daily', ...Array.from({ length: 20 }, (_, i) => `daily/${2000 + i}`)]
  const start = performance.now()
  expect(treeRows(list, { ...base, expanded })).toHaveLength(7321)
  expect(performance.now() - start).toBeLessThan(1000)
})
