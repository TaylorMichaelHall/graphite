import type { Target } from './NoteView.tsx'

export interface Tab {
  id: number
  /** What it shows, or null for a new, empty tab. */
  target: Target | null
  back: string[]
  forward: string[]
}

/** There's always at least one tab, and one of them is active. */
export interface Tabs {
  list: Tab[]
  active: number
  /** Notes whose tabs were closed, latest last. */
  closed: string[]
}

export type How = 'push' | 'replace' | 'back' | 'forward' | 'tab'

let nextId = 0
const tab = (target: Target | null): Tab => ({
  id: ++nextId,
  target: target && { ...target, id: ++nextId },
  back: [],
  forward: [],
})

export function newTabs(targets: Target[] = [], active = 0): Tabs {
  const list = targets.length ? targets.map(tab) : [tab(null)]
  return { list, active: (list[active] ?? list.at(-1)!).id, closed: [] }
}

export const activeTab = (s: Tabs): Tab => s.list.find((t) => t.id === s.active)!

const change = (s: Tabs, id: number, fn: (t: Tab) => Tab): Tabs => ({
  ...s,
  list: s.list.map((t) => (t.id === id ? fn(t) : t)),
})
/** The same note stays as it is, but may be asked to go somewhere in it. */
const show = (t: Tab, target: Target): Tab => ({
  ...t,
  target: { ...target, id: t.target?.path === target.path ? t.target.id : ++nextId },
})

export function openIn(s: Tabs, target: Target, how: How = 'push'): Tabs {
  const cur = activeTab(s)
  const from = cur.target?.path
  if (how === 'push' || how === 'tab') {
    // A note that's open somewhere is gone to, not opened twice.
    const there = from === target.path ? cur : s.list.find((t) => t.target?.path === target.path)
    if (there) {
      const next = change({ ...s, active: there.id }, there.id, (t) => show(t, target))
      return cur.target ? next : { ...next, list: next.list.filter((t) => t.id !== cur.id) }
    }
    if (how === 'tab' && cur.target) {
      const fresh = tab(target)
      const list = [...s.list]
      list.splice(list.indexOf(cur) + 1, 0, fresh)
      return { ...s, list, active: fresh.id }
    }
  }
  const { back, forward } = cur
  const stacks =
    !from || from === target.path || how === 'replace'
      ? {}
      : how === 'back'
        ? { back: back.slice(0, -1), forward: [...forward, from] }
        : how === 'forward'
          ? { back: [...back, from], forward: forward.slice(0, -1) }
          : { back: [...back, from].slice(-100), forward: [] }
  return change(s, cur.id, (t) => ({ ...show(t, target), ...stacks }))
}

/** Adds an empty tab at the end, or goes to the one there is. */
export function blankTab(s: Tabs): Tabs {
  const empty = s.list.find((t) => !t.target)
  if (empty) return { ...s, active: empty.id }
  const fresh = tab(null)
  return { ...s, list: [...s.list, fresh], active: fresh.id }
}

export function closeTabs(s: Tabs, ids: number[], reopenable = true): Tabs {
  const gone = s.list.filter((t) => ids.includes(t.id))
  const list = s.list.filter((t) => !ids.includes(t.id))
  const paths = reopenable ? gone.flatMap((t) => t.target?.path ?? []) : []
  const closed = [...s.closed.filter((p) => !paths.includes(p)), ...paths].slice(-50)
  if (!list.length) return { ...newTabs(), closed }
  if (list.some((t) => t.id === s.active)) return { ...s, list, closed }
  // The tab that takes its place: the next one still there, or else the one before.
  const at = s.list.findIndex((t) => t.id === s.active)
  const next = s.list.slice(at).find((t) => list.includes(t)) ?? s.list.slice(0, at).findLast((t) => list.includes(t))!
  return { ...s, list, closed, active: next.id }
}

/** The tab `by` places along, going round at the ends. */
export const stepTab = (s: Tabs, by: number): number => {
  const at = s.list.findIndex((t) => t.id === s.active)
  return s.list[(at + by + s.list.length) % s.list.length]!.id
}

export function moveTab(s: Tabs, id: number, to: number): Tabs {
  const t = s.list.find((x) => x.id === id)
  if (!t || s.list[to] === t) return s
  const list = s.list.filter((x) => x !== t)
  list.splice(to, 0, t)
  return { ...s, list }
}

/** Follows renamed notes. The notes stay open as they are. */
export function renameIn(s: Tabs, fix: (path: string) => string): Tabs {
  // Where to go in the note is left out, as it's been gone to already.
  const follow = (t: Target) => (fix(t.path) === t.path ? t : { id: t.id, path: fix(t.path) })
  return {
    ...s,
    list: s.list.map((t) => ({
      ...t,
      target: t.target && follow(t.target),
      back: t.back.map(fix),
      forward: t.forward.map(fix),
    })),
    closed: s.closed.map(fix),
  }
}

/** Shows another note in place of one that's no longer there. */
export const replaceIn = (s: Tabs, id: number, path: string): Tabs => change(s, id, (t) => show(t, { path }))
