import { useEffect, useRef } from 'react'

/** Twelve months of one year, shaded by how many of their days have a note. */
export function MonthPicker({
  year,
  setYear,
  month,
  today,
  written,
  height,
  onPick,
  onClose,
}: {
  year: number
  setYear: (y: number) => void
  /** The month the calendar was on. */
  month: Date
  today: Date
  /** Days with a note, by month, as in 2026-12. */
  written: Map<string, number>
  /** As tall as the days it stands in for, so the files below stay put. */
  height: number
  onPick: (m: Date) => void
  onClose: () => void
}) {
  const box = useRef<HTMLDivElement>(null)
  /** The month to focus once its year is showing. */
  const focus = useRef<number | null>(month.getMonth())
  useEffect(() => {
    if (focus.current === null) return
    box.current!.querySelectorAll('button')[focus.current]!.focus()
    focus.current = null
  })

  const latest = useRef({ year, setYear })
  latest.current = { year, setYear }
  useEffect(() => {
    const el = box.current!
    let turned = 0
    const wheel = (e: WheelEvent) => {
      if (e.ctrlKey) return
      e.preventDefault()
      turned += e.deltaMode === 0 ? e.deltaY : e.deltaY * 40
      if (Math.abs(turned) < 60) return
      latest.current.setYear(latest.current.year + Math.sign(turned))
      turned = 0
    }
    // React's own wheel handler can't stop the sidebar from scrolling.
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [])

  const onKeyDown = (e: React.KeyboardEvent) => {
    const at = [...box.current!.querySelectorAll('button')].indexOf(e.target as HTMLButtonElement)
    const by = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -3, ArrowDown: 3, PageUp: -12, PageDown: 12 }[e.key]
    if (e.altKey || (e.key !== 'Escape' && by === undefined)) return
    e.preventDefault()
    e.stopPropagation()
    if (by === undefined) return onClose()
    const to = new Date(year, Math.max(0, at) + by, 1)
    focus.current = to.getMonth()
    if (to.getFullYear() !== year) setYear(to.getFullYear())
    else box.current!.querySelectorAll('button')[to.getMonth()]!.focus()
  }

  return (
    <div
      className="months"
      ref={box}
      role="group"
      aria-label={`Months of ${year}`}
      style={{ height }}
      onKeyDown={onKeyDown}
    >
      {Array.from({ length: 12 }, (_, i) => {
        const d = new Date(year, i, 1)
        const n = written.get(`${String(year).padStart(4, '0')}-${String(i + 1).padStart(2, '0')}`) ?? 0
        const now = year === today.getFullYear() && i === today.getMonth()
        const on = year === month.getFullYear() && i === month.getMonth()
        const about = `${d.toLocaleDateString([], { month: 'long', year: 'numeric' })}, ${n || 'no'} day${n === 1 ? '' : 's'} written`
        const cls = ['day', now && 'today', on && 'selected', n > 0 && `s${n < 8 ? 1 : n < 16 ? 2 : n < 24 ? 3 : 4}`]
        return (
          <button
            key={i}
            className={cls.filter(Boolean).join(' ')}
            title={about}
            aria-label={about}
            aria-current={now ? 'date' : undefined}
            onClick={() => onPick(d)}
          >
            {d.toLocaleDateString([], { month: 'short' })}
          </button>
        )
      })}
    </div>
  )
}
