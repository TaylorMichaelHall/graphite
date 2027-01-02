import { expect, test } from 'vitest'
import { noteStatistics } from '../src/core/statistics.ts'
import { connections, journalEntries, journalYear, related } from '../src/shared/statistics.ts'

function stats(data: Record<string, string>) {
  return noteStatistics(
    Object.keys(data).map((path) => ({ path, blob: path, time: 0, size: 0, words: 10 })),
    new Map(Object.entries(data)),
  )
}

test('links count distinct destinations, ignoring attachments, self references, code and private files', () => {
  const notes = stats({
    'Start.md':
      '[[Start]] [[Garden#Plans|alias]] ![[Garden]] [meeting](Work/Team%20day.md) ![[file.png]] [[Missing]] [[.secret]] [[Templates/Plan]]\n\n`[[Example]]`\n\n~~~\n[[Example]]\n~~~',
    'Garden.md': '',
    'Work/Team day.md': '',
    'Example.md': '',
    'file.png': '',
    '.secret.md': '',
    'Templates/Plan.md': '',
  })
  const graph = connections(notes)
  expect(graph.links).toBe(2)
  expect(graph.byPath.get('Start.md')?.links).toEqual(['Garden.md', 'Work/Team day.md'])
  expect(graph.isolated.map((n) => n.path)).toEqual(['Example.md'])
  expect(graph.byPath.size).toBe(4)
})

test('suggestions explain shared targets and co-mentions and skip direct links', () => {
  const graph = connections(
    stats({
      'A.md': '[[Topic]] [[Direct]]',
      'B.md': '[[Topic]]',
      'C.md': '[[Topic]]',
      'Source.md': '[[A]] [[B]]',
      'Topic.md': '',
      'Direct.md': '[[Topic]]',
    }),
  )
  expect(graph.ranked[0]?.path).toBe('Topic.md')
  expect(related(graph, 'A.md')).toEqual([
    { path: 'B.md', shared: ['Topic.md'], together: ['Source.md'] },
    { path: 'C.md', shared: ['Topic.md'], together: [] },
  ])
})

test('year totals follow daily folder and format across leap day, ignoring blanks and other years', () => {
  const notes = stats({
    'Days/2024/28-02-2024.md': '[[Garden]] [[Garden]]',
    'Days/29-02-2024.md': '[[Garden]]',
    'Days/01-03-2024.md': '[[Garden]]',
    'Days/03-03-2024.md': '',
    'Days/31-12-2023.md': '',
    'Garden.md': '',
  })
  notes[3]!.words = 0
  const entries = journalEntries(notes, { dailyFolder: 'Days', dailyFormat: 'DD-MM-YYYY' })
  const year = journalYear(entries, 2024)
  expect(year.days.length).toBe(366)
  expect(year).toMatchObject({ words: 30, active: 3, longest: 3 })
  expect(year.months[1]).toEqual({ days: 2, words: 20 })
  expect(year.topics[0]?.counts.slice(1, 3)).toEqual([2, 1])
  expect(journalYear(entries, 2025)).toMatchObject({ active: 0, longest: 0, topics: [] })
})
