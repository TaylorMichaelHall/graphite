import { afterAll, expect, test } from 'vitest'
import { Vault } from '../src/core/vault.ts'
import {
  DAILY_FORMATS,
  dailyFiles,
  dailyPath,
  dateOfDaily,
  dayNamed,
  earlierYears,
  isFormat,
  parseFormat,
  planFormat,
} from '../src/shared/daily.ts'
import { cleanup, contents, device, FAST, PASSWORD, tmp } from './helpers.ts'

afterAll(cleanup)
const named = (dailyFormat: string, dailyFolder = '/daily_notes/') => ({ dailyFolder, dailyFormat })
const day = new Date(2026, 0, 5)

test('names days in each format', () => {
  expect(DAILY_FORMATS.map((f) => dailyPath(named(f, ''), day).slice(0, -3))).toEqual([
    '2026-01-05',
    '2026-01-05 Monday',
    '2026/01/2026-01-05',
    '20260105',
    '05-01-2026',
    '01-05-2026',
    '05.01.2026',
    '5 January 2026',
    'January 5, 2026',
  ])
  expect(dailyPath(named('dddd, MMM Do YYYY [log]'), day)).toBe('daily_notes/Monday, Jan 5th 2026 log.md')
  expect(dailyPath(named('nonsense'), day)).toBe('daily_notes/2026-01-05.md')
})

test('every preset reads back every day for 30 years', () => {
  for (const f of DAILY_FORMATS) {
    const { write, read } = parseFormat(f)
    for (let i = 0; i < 366 * 30; i++) {
      const d = new Date(2005, 0, 1 + i)
      if (read(write(d))?.getTime() !== d.getTime()) throw new Error(`${f}: ${write(d)}`)
    }
  }
})

test('only real days in the right place count', () => {
  const iso = named('YYYY-MM-DD')
  expect(dateOfDaily(iso, 'daily_notes/2026-01-05.md')).toEqual(day)
  for (const p of [
    'daily_notes/2026-02-31.md',
    'other/2026-01-05.md',
    'daily_notes/2026-1-5.md',
    'daily_notes/2026-01-05.png',
  ])
    expect(dateOfDaily(iso, p), p).toBeNull()
  expect(dateOfDaily(named('YYYY-MM-DD dddd'), 'daily_notes/2026-01-05 Friday.md')).toBeNull()
})

test('earlier years of a day, latest first, wherever they are filed', () => {
  const paths = [
    'daily_notes/2019/2019-01-05.md',
    'daily_notes/2025-01-05.md',
    'daily_notes/2026-01-05.md',
    'daily_notes/2027-01-05.md',
    'daily_notes/2024-01-06.md',
    'daily_notes/2024-02-05.md',
    'other/2024-01-05.md',
    'daily_notes/2024-02-29.md',
  ]
  const on = (d: Date) => earlierYears(paths, named('YYYY-MM-DD'), d).map((x) => x.path)
  expect(on(day)).toEqual(['daily_notes/2025-01-05.md', 'daily_notes/2019/2019-01-05.md'])
  expect(on(new Date(2028, 1, 29))).toEqual(['daily_notes/2024-02-29.md'])
  expect(on(new Date(2025, 2, 1))).toEqual([])
})

test('days can be filed in subfolders', () => {
  const iso = named('YYYY-MM-DD')
  const old = new Date(2020, 5, 1)
  expect(dateOfDaily(iso, 'daily_notes/2020/2020-06-01.md')).toEqual(old)
  expect(dateOfDaily(iso, 'daily_notes/archive/2020/06/2020-06-01.md')).toEqual(old)
  expect(dateOfDaily(iso, 'daily_notes/2020/trip.md')).toBeNull()
  // Year and month folders in the format, but this one was filed by hand.
  expect(dateOfDaily(named('YYYY/MM/YYYY-MM-DD'), 'daily_notes/old/2020-06-01.md')).toEqual(old)
  expect(dateOfDaily(named('YYYY/MM/DD'), 'daily_notes/old/01.md')).toBeNull()
  // At the top of the vault, only year folders count.
  expect(dateOfDaily(named('YYYY-MM-DD', ''), '2020/2020-06-01.md')).toEqual(old)
  expect(dateOfDaily(named('YYYY-MM-DD', ''), 'Meetings/2020-06-01.md')).toBeNull()

  const at = dailyFiles(
    [
      'daily_notes/2020/2020-06-01.md',
      'daily_notes/x/2026-01-05.md',
      'daily_notes/2026-01-05.md',
      'daily_notes/y/2026-01-05.md',
    ],
    iso,
  )
  expect([...at]).toEqual([
    ['2020-06-01', 'daily_notes/2020/2020-06-01.md'],
    ['2026-01-05', 'daily_notes/2026-01-05.md'],
  ])

  // Changing the format leaves filed days in their folders.
  expect(planFormat(['daily_notes/2020/2020-06-01.md', 'daily_notes/2026-01-05.md'], iso, 'D MMMM YYYY').moves).toEqual(
    [
      ['daily_notes/2020/2020-06-01.md', 'daily_notes/2020/1 June 2020.md'],
      ['daily_notes/2026-01-05.md', 'daily_notes/5 January 2026.md'],
    ],
  )
})

test('explains unusable formats', () => {
  const why = (f: string) => {
    try {
      parseFormat(f)
      return ''
    } catch (e) {
      return (e as Error).message
    }
  }
  expect(why('MM-DD')).toContain('year')
  expect(why('')).toContain('year')
  expect(why('YYYY-MM')).toContain('day')
  expect(why('YYYY-MM-DD HH')).toContain('“H”')
  expect(why('[a] YYYY:MM:DD')).toContain(':')
  expect(why('[../]YYYY-MM-DD')).not.toBe('')
  expect(why('[.]YYYY-MM-DD')).toContain('usable')
  expect(why('YYYY-MM-DD/')).not.toBe('')
  expect(why('YYYYMD')).toContain('between')
  expect(isFormat('YYYY-MM-DD')).toBe(true)
  expect(isFormat('MM-DD')).toBe(false)
})

test('links and typed names find days', () => {
  expect(dayNamed(named('MMMM D, YYYY'), 'January 5, 2026')).toEqual(day)
  expect(dayNamed(named('MMMM D, YYYY'), '2026-01-05')).toEqual(day)
  expect(dayNamed(named('YYYY/MM/DD-MM-YYYY'), '05-01-2026')).toEqual(day)
  expect(dayNamed(named('YYYY-MM-DD'), 'January 5, 2026')).toBeNull()
})

test('changing format renames days that swap names, fixes links, and changes back exactly', async () => {
  const v = await Vault.create(await tmp(), PASSWORD, device('a'), FAST)
  const start = named('DD-MM-YYYY')
  await v.create('daily_notes/05-03-2024.md', 'fifth of March, next [[03-05-2024]]')
  await v.create('daily_notes/03-05-2024.md', 'third of May')
  await v.create('daily_notes/25-12-2024.md', 'christmas')
  await v.create('daily_notes/ideas.md', 'not a day')
  await v.create('Log.md', '[[05-03-2024|that day]] and [[25-12-2024#Dinner]]')
  const before = await contents(v)
  const { moves, blocked } = planFormat(v.paths(), start, 'MM-DD-YYYY')
  expect(blocked).toEqual([])
  await v.rename(moves)
  expect(await contents(v)).toEqual({
    'Log.md': '[[03-05-2024|that day]] and [[12-25-2024#Dinner]]',
    'daily_notes/03-05-2024.md': 'fifth of March, next [[05-03-2024]]',
    'daily_notes/05-03-2024.md': 'third of May',
    'daily_notes/12-25-2024.md': 'christmas',
    'daily_notes/ideas.md': 'not a day',
  })
  await v.rename(planFormat(v.paths(), named('MM-DD-YYYY'), 'DD-MM-YYYY').moves)
  expect(await contents(v)).toEqual(before)

  // Nothing is overwritten: a day whose new name is taken stays where it is.
  await v.create('daily_notes/2024-12-25.md', 'already here')
  const plan = planFormat(v.paths(), start, 'YYYY-MM-DD')
  expect(plan.blocked).toEqual(['daily_notes/25-12-2024.md'])
  expect(plan.moves).toHaveLength(2)
  await v.close()
})
