import { useEffect, useMemo, useRef, useState } from 'react'
import { dailyFiles, isoDate } from '../shared/daily.ts'
import type { FileInfo, Settings } from '../shared/types.ts'
import { MonthPicker } from './MonthPicker.tsx'
import { Icon, IconButton, wantsTab } from './ui.tsx'

/** How dark to shade a day: like pencil grades, from a light 4H to a dark 6B. */
export const shade = (words: number) => (words <= 0 ? 0 : words < 60 ? 1 : words < 200 ? 2 : words < 500 ? 3 : 4)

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
  onOpen: (d: Date, tab: boolean) => void
}) {
  const [month, setMonth] = useState(() => new Date(today.getFullYear(), today.getMonth(), 1))
  /** The year showing in the month picker, while it's open. */
  const [year, setYear] = useState<number | null>(null)
  const grid = useRef<HTMLDivElement>(null)
  const height = useRef(0)
  const title = useRef<HTMLButtonElement>(null)
  const key = selected ? isoDate(selected) : ''
  useEffect(() => {
    setYear(null)
    if (selected) setMonth(new Date(selected.getFullYear(), selected.getMonth(), 1))
  }, [key])
  const words = useMemo(() => {
    const byPath = new Map(list.map((f) => [f.path, f.words]))
    const days = dailyFiles([...byPath.keys()], settings)
    return new Map([...days].map(([iso, path]) => [iso, byPath.get(path)!]))
  }, [list, settings.dailyFolder, settings.dailyFormat])
  const written = useMemo(() => {
    const out = new Map<string, number>()
    for (const iso of words.keys()) out.set(iso.slice(0, 7), (out.get(iso.slice(0, 7)) ?? 0) + 1)
    return out
  }, [words])

  const lead = (month.getDay() - settings.weekStart + 7) % 7
  const days = Array.from({ length: 42 }, (_, i) => new Date(month.getFullYear(), month.getMonth(), i - lead + 1))
  const rows = days[35]!.getMonth() === month.getMonth() ? 42 : days[28]!.getMonth() === month.getMonth() ? 35 : 28
  const step = (n: number) =>
    year === null ? setMonth(new Date(month.getFullYear(), month.getMonth() + n, 1)) : setYear(year + n)
  const show = (d: Date) => {
    setMonth(new Date(d.getFullYear(), d.getMonth(), 1))
    setYear(null)
    title.current?.focus()
  }
  const togglePicker = () => {
    height.current = grid.current?.offsetHeight ?? height.current
    setYear(year === null ? month.getFullYear() : null)
  }
  const what = year === null ? 'month' : 'year'

  return (
    <section className="calendar" aria-label="Daily notes">
      <header>
        <button
          ref={title}
          className="month"
          onClick={togglePicker}
          aria-expanded={year !== null}
          title={year === null ? 'Choose a month' : 'Back to the days'}
        >
          {year ?? month.toLocaleDateString([], { month: 'long', year: 'numeric' })}
          <Icon name="down" />
        </button>
        {year !== null && (
          <button className="this-month" onClick={() => show(today)}>
            This month
          </button>
        )}
        <IconButton icon="left" label={`Previous ${what}`} onClick={() => step(-1)} />
        <IconButton icon="right" label={`Next ${what}`} onClick={() => step(1)} />
      </header>
      {year !== null ? (
        <MonthPicker
          year={year}
          setYear={setYear}
          month={month}
          today={today}
          written={written}
          height={height.current}
          onPick={show}
          onClose={() => show(month)}
        />
      ) : (
        <div className="grid" ref={grid}>
          {days.slice(0, 7).map((d) => (
            <span key={d.getDay()} className="weekday" aria-hidden="true">
              {d.toLocaleDateString([], { weekday: 'narrow' })}
            </span>
          ))}
          {days.slice(0, rows).map((d) => {
            const iso = isoDate(d)
            const w = words.get(iso)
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
                onClick={(e) => onOpen(d, wantsTab(e))}
                onAuxClick={(e) => e.button === 1 && onOpen(d, true)}
              >
                {d.getDate()}
              </button>
            )
          })}
        </div>
      )}
    </section>
  )
}
