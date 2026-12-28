import { useMemo, useState } from 'react'
import { basename, dirname, isMarkdown, titleOf } from '../shared/paths.ts'
import { isMac } from './ui.tsx'

export const nameOf = (path: string) => (isMarkdown(path) ? titleOf(path) : basename(path))

/** A list of files to filter and pick several from. */
export function usePicks<T extends { path: string }>(list: T[]) {
  const [filter, setFilter] = useState('')
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set())
  const [at, setAt] = useState<string | null>(null)
  const [anchor, setAnchor] = useState<string | null>(null)
  const shown = useMemo(
    () => list.filter((d) => d.path.toLowerCase().includes(filter.trim().toLowerCase())),
    [list, filter],
  )
  // Only what's showing counts, so nothing out of sight gets deleted.
  const picked = shown.filter((d) => chosen.has(d.path))
  const cursor = shown.find((d) => d.path === at)

  const pick = (i: number, extend: boolean, toggle: boolean) => {
    const d = shown[Math.max(0, Math.min(shown.length - 1, i))]
    if (!d) return
    setAt(d.path)
    document.getElementById(`pick-${shown.indexOf(d)}`)?.scrollIntoView({ block: 'nearest' })
    if (extend) {
      const start = Math.max(
        0,
        shown.findIndex((x) => x.path === anchor),
      )
      const end = shown.indexOf(d)
      setChosen(new Set(shown.slice(Math.min(start, end), Math.max(start, end) + 1).map((x) => x.path)))
      return
    }
    setAnchor(d.path)
    const next = new Set(toggle ? picked.map((x) => x.path) : [])
    if (!next.delete(d.path)) next.add(d.path)
    setChosen(next)
  }
  const pickAll = () => setChosen(new Set(shown.map((d) => d.path)))
  const clear = () => setChosen(new Set())
  return { filter, setFilter, chosen, shown, picked, cursor, pick, pickAll, clear }
}

export function PickList<T extends { path: string }>({
  picks,
  label,
  detail,
  onDelete,
}: {
  picks: ReturnType<typeof usePicks<T>>
  label: string
  detail: (d: T) => string
  onDelete: () => void
}) {
  const { shown, cursor, chosen, pick } = picks
  return (
    <div
      role="listbox"
      aria-label={label}
      aria-multiselectable="true"
      aria-activedescendant={cursor && `pick-${shown.indexOf(cursor)}`}
      tabIndex={0}
      onKeyDown={(e) => {
        const i = cursor ? shown.indexOf(cursor) : -1
        if (e.key === 'ArrowDown') pick(i + 1, e.shiftKey, false)
        else if (e.key === 'ArrowUp') pick(i - 1, e.shiftKey, false)
        else if (e.key === 'Delete') onDelete()
        else if ((isMac ? e.metaKey : e.ctrlKey) && e.key.toLowerCase() === 'a') picks.pickAll()
        else return
        e.preventDefault()
      }}
    >
      {shown.map((d, i) => (
        <div
          key={d.path}
          id={`pick-${i}`}
          role="option"
          aria-selected={chosen.has(d.path)}
          className={chosen.has(d.path) ? 'on' : ''}
          title={d.path}
          onClick={(e) => pick(i, e.shiftKey, e.ctrlKey || e.metaKey)}
        >
          <strong>{nameOf(d.path)}</strong>
          <span>{[dirname(d.path), detail(d)].filter(Boolean).join(' · ')}</span>
        </div>
      ))}
      {!shown.length && <p>Nothing matches.</p>}
    </div>
  )
}
