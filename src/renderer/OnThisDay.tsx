import { useEffect, useMemo, useState } from 'react'
import { earlierYears } from '../shared/daily.ts'
import { body, excerpt } from '../shared/parts.ts'
import type { Settings } from '../shared/types.ts'
import { api } from './api.ts'
import type { Files } from './files.ts'
import { Icon, wantsTab } from './ui.tsx'

/** What was written on the same date in the years before. */
export function OnThisDay({
  day,
  settings,
  index,
  folded,
  onFold,
  onOpen,
}: {
  day: Date
  settings: Settings
  index: Files
  folded: boolean
  onFold(): void
  onOpen(path: string, tab: boolean): void
}) {
  const [found, setFound] = useState<{ path: string; day: Date; text: string }[]>([])
  const days = useMemo(() => {
    const blobs = new Map(index.list.map((f) => [f.path, f.blob]))
    return earlierYears([...blobs.keys()], settings, day).map((d) => ({ ...d, blob: blobs.get(d.path)! }))
  }, [index, settings.dailyFolder, settings.dailyFormat, day.getTime()])
  // The file list changes with every save, but these notes seldom do.
  const key = days.map((d) => `${d.path}/${d.blob}`).join('\n')
  useEffect(() => {
    let live = true
    void Promise.all(
      days.map(async (d) => {
        const text = await api.readText(d.path).then(
          (r) => r.text,
          () => '',
        )
        return body(text).trim() ? [{ path: d.path, day: d.day, text: excerpt(text) }] : []
      }),
    ).then((x) => live && setFound(x.flat()))
    return () => void (live = false)
  }, [key])
  if (!found.length) return null
  return (
    <section className="backlinks on-this-day">
      <h2>
        <button aria-expanded={!folded} onClick={onFold}>
          On this day
          <span className={`twist ${folded ? '' : 'open'}`}>
            <Icon name="right" />
          </span>
        </button>
      </h2>
      <ul hidden={folded}>
        {found.map((d) => (
          <li key={d.path}>
            <button
              onClick={(e) => onOpen(d.path, wantsTab(e))}
              onAuxClick={(e) => e.button === 1 && onOpen(d.path, true)}
            >
              <strong>
                {d.day.getFullYear()} <small>{d.day.toLocaleDateString([], { weekday: 'long' })}</small>
              </strong>
              <span>{d.text}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}
