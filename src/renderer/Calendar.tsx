import { useEffect, useMemo, useState } from 'react'
import { dailyPath, isoDate } from '../shared/daily.ts'
import type { FileInfo, Settings } from '../shared/types.ts'
import { IconButton } from './ui.tsx'

/** How dark to shade a day: like pencil grades, from a light 4H to a dark 6B. */
const shade = (words: number) => (words <= 0 ? 0 : words < 60 ? 1 : words < 200 ? 2 : words < 500 ? 3 : 4)

export function Calendar({
  list,
  settings,
  selected,
  today,
  onOpen,
}: {
  list: FileInfo[]
  settings: Settings
  selected: Date | null
  today: Date
  onOpen: (d: Date) => void
}) {
  const [month, setMonth] = useState(() => new Date(today.getFullYear(), today.getMonth(), 1))
  const key = selected ? isoDate(selected) : ''
  useEffect(() => {
    if (selected) setMonth(new Date(selected.getFullYear(), selected.getMonth(), 1))
  }, [key])
  const words = useMemo(() => new Map(list.map((f) => [f.path, f.words])), [list])

  const lead = (month.getDay() - settings.weekStart + 7) % 7
  const days = Array.from({ length: 42 }, (_, i) => new Date(month.getFullYear(), month.getMonth(), i - lead + 1))
  const rows = days[35]!.getMonth() === month.getMonth() ? 42 : days[28]!.getMonth() === month.getMonth() ? 35 : 28
  const step = (n: number) => setMonth(new Date(month.getFullYear(), month.getMonth() + n, 1))

  return (
    <section className="calendar" aria-label="Daily notes">
      <header>
        <button
          className="month"
          onClick={() => setMonth(new Date(today.getFullYear(), today.getMonth(), 1))}
          title="Show this month"
        >
          {month.toLocaleDateString([], { month: 'long', year: 'numeric' })}
        </button>
        <IconButton icon="left" label="Previous month" onClick={() => step(-1)} />
        <IconButton icon="right" label="Next month" onClick={() => step(1)} />
      </header>
      <div className="grid">
        {days.slice(0, 7).map((d) => (
          <span key={d.getDay()} className="weekday" aria-hidden="true">
            {d.toLocaleDateString([], { weekday: 'narrow' })}
          </span>
        ))}
        {days.slice(0, rows).map((d) => {
          const w = words.get(dailyPath(settings, d))
          const iso = isoDate(d)
          const cls = [
            'day',
            d.getMonth() !== month.getMonth() && 'outside',
            iso === isoDate(today) && 'today',
            iso === key && 'selected',
            w !== undefined && `s${Math.max(1, shade(w))}`,
          ]
            .filter(Boolean)
            .join(' ')
          const about = `${d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' })}${w === undefined ? ', no note' : `, ${w} word${w === 1 ? '' : 's'}`}`
          return (
            <button
              key={iso}
              className={cls}
              title={about}
              aria-label={about}
              aria-current={iso === isoDate(today) ? 'date' : undefined}
              onClick={() => onOpen(d)}
            >
              {d.getDate()}
            </button>
          )
        })}
      </div>
    </section>
  )
}
