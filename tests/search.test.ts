import { afterAll, expect, test } from 'vitest'
import { Vault } from '../src/core/vault.ts'
import { fold, locate, NO_FILTER, parseQuery } from '../src/shared/search.ts'
import { cleanup, device, FAST, PASSWORD, tmp } from './helpers.ts'

afterAll(cleanup)
const daily = { dailyFolder: 'daily', dailyFormat: 'YYYY-MM-DD' }

test('queries split into words and quoted phrases', () => {
  expect(parseQuery('Red  "Big  House" red')).toEqual(['red', 'big house'])
  expect(parseQuery('“curly quotes” it’s')).toEqual(['curly quotes', "it's"])
  expect(parseQuery('one "still typing')).toEqual(['one', 'still typing'])
  expect(parseQuery(' "" " ')).toEqual([])
})

test('accents match either way, and the match is marked where it was written', () => {
  expect(fold('CAFÉ Ångström')).toBe('cafe angstrom')
  for (const cafe of ['café', 'cafe\u0301']) {
    const line = `😀 İ at the ${cafe} noir`
    const m = locate(line, 'cafe')!
    expect(line.slice(m.from, m.to)).toBe(cafe)
    const both = locate(line, 'cafe noir')!
    expect(line.slice(both.from, both.to)).toBe(`${cafe} noir`)
  }
  expect(fold('ΟΔΟΣ')).toBe(fold('οδος'))
  expect(locate('plain', 'x')).toBeNull()
})

test('searching notes by phrase, accent, folder and date', async () => {
  let t = new Date(2026, 5, 15, 12).getTime()
  const v = await Vault.create(
    await tmp(),
    PASSWORD,
    device('a', () => t),
    FAST,
  )
  await v.create('daily/2024/2024-03-01.md', 'first\nLunch at the Café Noir with Zoë')
  await v.create('daily/2026-01-02.md', 'noir film, then a cafe')
  await v.create('work/plan.md', 'cafe noir budget')
  t = new Date(2026, 6, 1, 12).getTime()
  await v.create('workshop/tools.md', 'cafe noir poster')
  const find = (q: string, f = {}) =>
    v
      .search(q, { ...NO_FILTER, ...f }, daily)
      .map((h) => h.path)
      .sort()

  expect(find('cafe noir')).toHaveLength(4)
  expect(find('"cafe noir"')).toEqual(['daily/2024/2024-03-01.md', 'work/plan.md', 'workshop/tools.md'])
  expect(find('"café noir" zoe')).toEqual(['daily/2024/2024-03-01.md'])
  const [hit] = v.search('"cafe noir" zoe', NO_FILTER, daily)
  const m = hit!.matches[0]!
  expect(m.text.slice(m.from, m.to)).toBe('Café Noir')
  expect(m.offset).toBe('first\nLunch at the '.length)

  // A folder includes what's inside it, but not others that start the same.
  expect(find('cafe', { folder: 'work' })).toEqual(['work/plan.md'])
  expect(find('cafe', { folder: 'daily' })).toHaveLength(2)
  // Daily notes go by their day; the rest by when they changed. Both ends count.
  expect(find('cafe', { from: '2024-03-01', to: '2024-03-01' })).toEqual(['daily/2024/2024-03-01.md'])
  expect(find('cafe', { from: '2026-06-15', to: '2026-06-30' })).toEqual(['work/plan.md'])
  expect(find('cafe', { from: '2026-01-01' })).toHaveLength(3)
  expect(find('cafe', { to: '2025-12-31' })).toHaveLength(1)
  // The file ending isn't part of the title.
  expect(find('md')).toEqual([])
  expect(find('plan')).toEqual(['work/plan.md'])
})
