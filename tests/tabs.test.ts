import { expect, test } from 'vitest'
import type { Tabs } from '../src/renderer/tabs.ts'
import {
  activeTab,
  blankTab,
  closeTabs,
  moveTab,
  newTabs,
  openIn,
  renameIn,
  replaceIn,
  stepTab,
} from '../src/renderer/tabs.ts'

const of = (...paths: string[]) => newTabs(paths.map((path) => ({ path })))
/** Paths in order, with the active one in brackets. */
const look = (s: Tabs) =>
  s.list.map((t) => (t.id === s.active ? `[${t.target?.path ?? ''}]` : (t.target?.path ?? ''))).join(' ')
const id = (s: Tabs, path: string) => s.list.find((t) => t.target?.path === path)!.id

test('opening in the same tab, and going back and forward', () => {
  let s = openIn(newTabs(), { path: 'a' })
  s = openIn(openIn(s, { path: 'b' }), { path: 'c' })
  expect(look(s)).toBe('[c]')
  expect(activeTab(s).back).toEqual(['a', 'b'])
  s = openIn(s, { path: 'b' }, 'back')
  expect(activeTab(s)).toMatchObject({ back: ['a'], forward: ['c'], target: { path: 'b' } })
  s = openIn(s, { path: 'c' }, 'forward')
  expect(activeTab(s)).toMatchObject({ back: ['a', 'b'], forward: [] })
  expect(activeTab(openIn(s, { path: 'x' }, 'replace')).back).toEqual(['a', 'b'])
  // Another place in the same note keeps it open as it is.
  const there = openIn(s, { path: 'c', offset: 5 })
  expect(activeTab(there).target).toEqual({ path: 'c', offset: 5, id: activeTab(s).target!.id })
  expect(activeTab(there).back).toEqual(['a', 'b'])
})

test('new tabs go beside the active one, and a note never opens twice', () => {
  let s = openIn(of('a', 'b'), { path: 'c' }, 'tab')
  expect(look(s)).toBe('a [c] b')
  const was = s.list[2]!.target!.id
  for (const how of ['push', 'tab'] as const) {
    const t = openIn(s, { path: 'b', offset: 3 }, how)
    expect(look(t)).toBe('a c [b]')
    expect(activeTab(t).target).toMatchObject({ id: was, offset: 3 })
  }
  // An empty tab is used, or goes away if it wasn't needed.
  s = blankTab(s)
  expect(look(s)).toBe('a c b []')
  expect(look(blankTab(s))).toBe('a c b []')
  expect(look(openIn(s, { path: 'd' }, 'tab'))).toBe('a c b [d]')
  expect(look(openIn(s, { path: 'a' }))).toBe('[a] c b')
})

test('closing', () => {
  const s = { ...of('a', 'b', 'c', 'd') }
  const on = (p: string) => ({ ...s, active: id(s, p) })
  const close = (p: string, ...gone: string[]) =>
    look(
      closeTabs(
        on(p),
        gone.map((x) => id(s, x)),
      ),
    )
  expect(close('b', 'b')).toBe('a [c] d')
  expect(close('d', 'd')).toBe('a b [c]')
  expect(close('a', 'c')).toBe('[a] b d')
  expect(close('c', 'c', 'd')).toBe('a [b]')
  expect(close('b', 'b', 'c')).toBe('a [d]')
  expect(close('b', 'a', 'b', 'c', 'd')).toBe('[]')
  expect(closeTabs(s, [id(s, 'a'), id(s, 'c')]).closed).toEqual(['a', 'c'])
  expect(closeTabs(s, [id(s, 'a')], false).closed).toEqual([])
})

test('moving, stepping and renaming', () => {
  const s = of('a', 'b', 'c')
  expect(look(moveTab(s, id(s, 'a'), 2))).toBe('b c [a]')
  expect(look(moveTab(s, id(s, 'c'), 0))).toBe('c [a] b')
  expect(stepTab(s, -1)).toBe(id(s, 'c'))
  expect(stepTab(s, 1)).toBe(id(s, 'b'))
  const back = openIn(s, { path: 'd' })
  const r = renameIn(back, (p) => (p === 'a' ? 'z' : p === 'd' ? 'y' : p))
  expect(look(r)).toBe('[y] b c')
  expect(activeTab(r).back).toEqual(['z'])
  expect(activeTab(r).target!.id).toBe(activeTab(back).target!.id)
  expect(replaceIn(s, id(s, 'b'), 'q').list[1]!.target!.id).not.toBe(s.list[1]!.target!.id)
})
