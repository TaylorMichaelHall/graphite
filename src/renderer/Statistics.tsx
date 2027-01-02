import { useEffect, useMemo, useState } from 'react'
import { dirname, titleOf } from '../shared/paths.ts'
import { fold } from '../shared/search.ts'
import { connections, journalEntries, journalYear, type NoteStats, related } from '../shared/statistics.ts'
import type { Settings } from '../shared/types.ts'
import { api } from './api.ts'
import { shade } from './Calendar.tsx'
import { IconButton, Modal, wantsTab } from './ui.tsx'

type Open = (path: string, tab: boolean) => void
const monthName = (month: number) => new Date(2020, month, 1).toLocaleString(undefined, { month: 'short' })
const number = (n: number) => n.toLocaleString()
const wordCount = (n: number) => number(n) + (n === 1 ? ' word' : ' words')
function Totals({ values }: { values: Record<string, number> }) {
  return (
    <dl className="totals">
      {Object.entries(values).map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{number(value)}</dd>
        </div>
      ))}
    </dl>
  )
}

export function Statistics({
  settings,
  current,
  startLinks,
  onOpen,
  onClose,
}: {
  settings: Settings
  current?: string
  startLinks: boolean
  onOpen: Open
  onClose: () => void
}) {
  const [notes, setNotes] = useState<NoteStats[] | null>(null)
  const [error, setError] = useState('')
  const [links, setLinks] = useState(startLinks)
  const [selected, setSelected] = useState(current)
  const [year, setYear] = useState<number>()
  useEffect(() => {
    void api.statistics().then(setNotes, (e) => setError(e.message))
  }, [])
  return (
    <Modal className="wide statistics" label="Statistics" onClose={onClose}>
      <header>
        <h2>Statistics</h2>
        <button aria-pressed={!links} onClick={() => setLinks(false)}>
          Journal
        </button>
        <button aria-pressed={links} onClick={() => setLinks(true)}>
          Connections
        </button>
        <IconButton icon="close" label="Close statistics" onClick={onClose} />
      </header>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!notes && !error && <p>Reading notes…</p>}
      {notes &&
        (links ? (
          <Connections notes={notes} selected={selected} select={setSelected} open={onOpen} />
        ) : (
          <Journal
            notes={notes}
            settings={settings}
            year={year}
            setYear={setYear}
            open={onOpen}
            explore={(path) => {
              setSelected(path)
              setLinks(true)
            }}
          />
        ))}
    </Modal>
  )
}

function Journal({
  notes,
  settings,
  year,
  setYear,
  open,
  explore,
}: {
  notes: NoteStats[]
  settings: Settings
  year?: number
  setYear: (y: number) => void
  open: Open
  explore: (p: string) => void
}) {
  const entries = useMemo(() => journalEntries(notes, settings), [notes, settings])
  const now = new Date().getFullYear()
  const years = [...new Set([...entries.keys()].map((s) => Number(s.slice(0, 4))))].sort((a, b) => b - a)
  const shown = year ?? (years.includes(now) ? now : (years[0] ?? now))
  const stats = useMemo(() => journalYear(entries, shown), [entries, shown])
  const [limit, setLimit] = useState(6)
  const [picked, pick] = useState<{ path: string; month: number }>()
  return (
    <>
      <div className="stat-heading">
        <h3>Daily notes</h3>
        <select
          aria-label="Journal year"
          value={shown}
          onChange={(e) => {
            pick(undefined)
            setYear(Number(e.target.value))
          }}
        >
          {(years.length ? years : [now]).map((y) => (
            <option key={y}>{y}</option>
          ))}
        </select>
      </div>
      <Totals
        values={{
          'Days written': stats.active,
          Words: stats.words,
          'Words per active day': Math.round(stats.words / (stats.active || 1)),
          'Longest streak (days)': stats.longest,
        }}
      />
      {!stats.active && <p className="stat-hint">Write in a daily note to see your activity here.</p>}
      <div className="stat-months">
        {stats.months.map((m, i) => {
          const days = stats.days.filter((d) => d.date.getMonth() === i)
          const lead = (days[0]!.date.getDay() - settings.weekStart + 7) % 7
          return (
            <section key={monthName(i)} aria-label={monthName(i)}>
              <div>
                <strong>{monthName(i)}</strong>
                <small title={m.days + (m.days === 1 ? ' active day' : ' active days')}>{wordCount(m.words)}</small>
              </div>
              <div className="stat-grid">
                {days.map(({ date, note, iso }, j) => {
                  const label =
                    date.toLocaleDateString(undefined, { dateStyle: 'full' }) + ' · ' + wordCount(note?.words ?? 0)
                  const style = j === 0 ? { gridColumnStart: lead + 1 } : undefined
                  return note ? (
                    <button
                      key={iso}
                      aria-label={label}
                      title={label}
                      className={'day s' + shade(note.words)}
                      style={style}
                      onClick={(e) => open(note.path, wantsTab(e))}
                    />
                  ) : (
                    <span key={iso} title={label} style={style} />
                  )
                })}
              </div>
            </section>
          )
        })}
      </div>
      <div className="stat-key">
        Words per day{' '}
        {[0, 1, 60, 200, 500].map((v, i) => (
          <span key={v}>
            <i className={'day s' + i} />
            {v}
            {v ? '+' : ''}
          </span>
        ))}
      </div>
      <h3>Notes mentioned in your journal</h3>
      <p className="stat-hint">
        Choose a monthly count to see the entries that linked to a note, or its title to explore connections.
      </p>
      {!stats.topics.length ? (
        <p>Link to a note with [[double brackets]] to see it here.</p>
      ) : (
        <div className="stat-matrix">
          <div>
            <span />
            {stats.months.map((_, i) => (
              <small key={monthName(i)}>{monthName(i)}</small>
            ))}
            <small>Year</small>
          </div>
          {stats.topics.slice(0, limit).map(({ path, counts, total }) => (
            <div key={path}>
              <button title={path} onClick={() => explore(path)}>
                {titleOf(path)} <small>{dirname(path)}</small>
              </button>
              {counts.map((n, i) => {
                const active = picked?.path === path && picked.month === i
                return n ? (
                  <button
                    key={monthName(i)}
                    aria-expanded={active}
                    aria-label={path + ' · ' + monthName(i) + ' · ' + n}
                    style={{
                      background:
                        'color-mix(in srgb, var(--accent) ' + Math.min(44, 9 + Math.sqrt(n) * 7) + '%, var(--paper))',
                    }}
                    onClick={() => pick(active ? undefined : { path, month: i })}
                  >
                    {n}
                  </button>
                ) : (
                  <span key={monthName(i)}>·</span>
                )
              })}
              <strong>{total}</strong>
              {picked?.path === path && (
                <div className="stat-entries">
                  {stats.days
                    .filter((d) => d.date.getMonth() === picked.month && d.note?.links.includes(path))
                    .map(({ iso, date, note }) => (
                      <button key={iso} title={note!.path} onClick={(e) => open(note!.path, wantsTab(e))}>
                        {date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
                      </button>
                    ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      {stats.topics.length > limit && <button onClick={() => setLimit(limit + 30)}>Show more notes</button>}
    </>
  )
}

function Connections({
  notes,
  selected,
  select,
  open,
}: {
  notes: NoteStats[]
  selected?: string
  select: (path: string) => void
  open: Open
}) {
  const graph = useMemo(() => connections(notes), [notes])
  const [query, setQuery] = useState('')
  const [alone, setAlone] = useState(false)
  const [limit, setLimit] = useState(50)
  const [trail, setTrail] = useState<string[]>([])
  const q = fold(query.trim())
  const filtered = (alone ? graph.isolated : graph.ranked).filter((n) => fold(n.path).includes(q))
  const note = (selected && graph.byPath.get(selected)) || graph.ranked[0]
  const path = note?.path ?? ''
  const suggestions = useMemo(() => (path ? related(graph, path) : []), [graph, path])
  const follow = (p: string) => {
    if (p !== path) setTrail((t) => [...t, path])
    select(p)
  }
  const row = (p: string, detail?: string) => (
    <button key={p} title={p} onClick={() => follow(p)}>
      <span>
        {titleOf(p)} <small>{dirname(p)}</small>
      </span>
      {detail && <small>{detail}</small>}
    </button>
  )
  const group = (title: string, paths: string[]) => (
    <section>
      <h3>
        {title} · {number(paths.length)}
      </h3>
      {paths.length ? <div>{paths.map((p) => row(p))}</div> : <small>None</small>}
    </section>
  )
  return (
    <>
      <Totals
        values={{
          Notes: notes.length,
          'Distinct links': graph.links,
          'Linked notes': notes.length - graph.isolated.length,
          'Unlinked notes': graph.isolated.length,
        }}
      />
      <p className="stat-hint">
        Each note counts once per destination. Templates, hidden notes and attachments are excluded.
      </p>
      {note ? (
        <div className="stat-explorer">
          <section className="stat-list">
            <input
              type="search"
              aria-label="Find a note"
              placeholder="Find a note"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                setLimit(50)
              }}
            />
            <select
              aria-label="Show notes"
              value={alone ? 'alone' : 'all'}
              onChange={(e) => {
                setAlone(e.target.value === 'alone')
                setLimit(50)
              }}
            >
              <option value="all">Most linked to</option>
              <option value="alone">Unlinked notes</option>
            </select>
            <div>
              {filtered.slice(0, limit).map((n) => {
                const count = graph.incoming.get(n.path)!.length
                return (
                  <button key={n.path} title={n.path} aria-current={path === n.path} onClick={() => follow(n.path)}>
                    <span>
                      {titleOf(n.path)}
                      <small>{dirname(n.path)}</small>
                    </span>
                    {!alone && <strong title="Incoming links">{count}</strong>}
                  </button>
                )
              })}
              {!filtered.length && <p className="stat-hint">No matching notes</p>}
              {filtered.length > limit && <button onClick={() => setLimit(limit + 100)}>Show more</button>}
            </div>
          </section>
          <section className="stat-detail" key={path}>
            <header>
              <IconButton
                icon="left"
                label="Previous connection"
                disabled={!trail.length}
                onClick={() => {
                  select(trail.at(-1)!)
                  setTrail(trail.slice(0, -1))
                }}
              />
              <strong>{path}</strong>
              <button onClick={(e) => open(path, wantsTab(e))}>Open note</button>
            </header>
            <div className="stat-directions">
              {group('Links here', graph.incoming.get(path)!)}
              {group('Links from here', note.links)}
            </div>
            <h3>Related, without a direct link</h3>
            {suggestions.length ? (
              suggestions
                .slice(0, 20)
                .map((m) =>
                  row(
                    m.path,
                    [
                      m.shared.length ? 'Both link to ' + m.shared.slice(0, 2).map(titleOf).join(', ') : '',
                      m.together.length ? 'Linked together in ' + m.together.slice(0, 2).map(titleOf).join(', ') : '',
                    ]
                      .filter(Boolean)
                      .join(' · '),
                  ),
                )
            ) : (
              <p className="stat-hint">No shared references found for this note.</p>
            )}
          </section>
        </div>
      ) : (
        <p>Start a note and link it to another with [[double brackets]].</p>
      )}
    </>
  )
}
