import { useEffect, useMemo, useRef, useState } from 'react'
import { type DailyNames, dailyFiles, dateOfDaily } from '../shared/daily.ts'
import { body } from '../shared/parts.ts'
import type { FileInfo } from '../shared/types.ts'
import { api } from './api.ts'
import { Modal, wantsTab } from './ui.tsx'

function Entry({ file, day, onOpen }: { file: FileInfo; day: Date; onOpen(tab: boolean): void }) {
  const [text, setText] = useState('Loading…')
  useEffect(() => {
    let live = true
    void api.readText(file.path).then(
      (r) => live && setText(body(r.text).trim() || 'Empty entry'),
      () => live && setText('Couldn’t read this entry.'),
    )
    return () => void (live = false)
  }, [file.blob, file.path])
  return (
    <article>
      <button title={file.path} onClick={(e) => onOpen(wantsTab(e))} onAuxClick={(e) => e.button === 1 && onOpen(true)}>
        {day.toLocaleDateString([], { dateStyle: 'full' })}
      </button>
      <div>{text}</div>
    </article>
  )
}

export function Timeline({
  list,
  daily,
  onOpen,
  onClose,
}: {
  list: FileInfo[]
  daily: DailyNames
  onOpen(path: string, tab: boolean): void
  onClose(): void
}) {
  const [month, setMonth] = useState('')
  const [limit, setLimit] = useState(12)
  const more = useRef<HTMLButtonElement>(null)
  const feed = useRef<HTMLDivElement>(null)
  const days = useMemo(() => {
    const files = new Map(list.map((f) => [f.path, f]))
    return [...dailyFiles([...files.keys()], daily)]
      .sort(([a], [b]) => b.localeCompare(a))
      .map(([date, path]) => ({ date, file: files.get(path)!, day: dateOfDaily(daily, path)! }))
  }, [list, daily.dailyFolder, daily.dailyFormat])
  const visible = days.filter((d) => d.date.startsWith(month))
  useEffect(() => {
    if (!more.current) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) setLimit((n) => n + 12)
      },
      { root: feed.current },
    )
    observer.observe(more.current)
    return () => observer.disconnect()
  }, [limit, visible.length, month])
  return (
    <Modal label="Journal timeline" className="wide timeline" onClose={onClose}>
      <header>
        <h2>Journal timeline</h2>
        <select
          aria-label="Filter by month"
          value={month}
          onChange={(e) => {
            setMonth(e.target.value)
            setLimit(12)
            feed.current?.scrollTo(0, 0)
          }}
        >
          <option value="">All months</option>
          {[...new Map(days.map((d) => [d.date.slice(0, 7), d.day]))].map(([key, date]) => (
            <option key={key} value={key}>
              {date.toLocaleDateString([], { month: 'long', year: 'numeric' })}
            </option>
          ))}
        </select>
        <button onClick={onClose}>Close</button>
      </header>
      <div className="feed" ref={feed}>
        {!visible.length && <p>Write a daily note to see it here.</p>}
        {visible.slice(0, limit).map(({ file, day }) => (
          <Entry key={file.path} file={file} day={day} onOpen={(tab) => onOpen(file.path, tab)} />
        ))}
        {limit < visible.length && (
          <button ref={more} onClick={() => setLimit((n) => n + 12)}>
            Earlier entries
          </button>
        )}
      </div>
    </Modal>
  )
}
