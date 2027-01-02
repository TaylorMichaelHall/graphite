import { useEffect, useMemo, useRef, useState } from 'react'
import type { DailyNames } from '../shared/daily.ts'
import { dateOfDaily } from '../shared/daily.ts'
import { basename, dirname, isHidden, isMarkdown, titleOf } from '../shared/paths.ts'
import type { SearchFilter } from '../shared/search.ts'
import { datedFilter, fold, NO_FILTER, type SavedSearch, searchKey } from '../shared/search.ts'
import type { TagInfo } from '../shared/tags.ts'
import type { FileInfo, SearchHit } from '../shared/types.ts'
import { SEARCH_LIMIT } from '../shared/types.ts'
import { api } from './api.ts'
import { Modal, wantsTab } from './ui.tsx'

/** Scores a loose match, or returns -1. Runs of letters and word starts count for more. */
export function fuzzy(query: string, text: string): number {
  const q = fold(query)
  const t = fold(text)
  const direct = t.indexOf(q)
  if (direct >= 0) return 1000 - direct - t.length / 100
  let score = 0
  let at = -1
  for (const ch of q) {
    if (ch === ' ') continue
    const i = t.indexOf(ch, at + 1)
    if (i < 0) return -1
    score += i === at + 1 ? 5 : /[\s/_-]/.test(t[i - 1] ?? ' ') ? 4 : 1
    at = i
  }
  return score - t.length / 100
}

export function QuickOpen({
  list,
  recent,
  onOpen,
  onCreate,
  onClose,
}: {
  list: FileInfo[]
  recent: string[]
  onOpen: (p: string, tab: boolean) => void
  onCreate: (name: string, tab: boolean) => void
  onClose: () => void
}) {
  const [q, setQ] = useState('')
  const [i, setI] = useState(0)
  const results = useMemo(() => {
    const rank = new Map(recent.map((p, n) => [p, recent.length - n]))
    const all = list.filter((f) => !isHidden(f.path))
    if (!q.trim())
      return all.sort((a, b) => (rank.get(b.path) ?? 0) - (rank.get(a.path) ?? 0) || b.time - a.time).slice(0, 30)
    return all
      .map((f) => ({ f, s: Math.max(fuzzy(q, titleOf(f.path)) + 1, fuzzy(q, f.path)) + (rank.has(f.path) ? 1 : 0) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, 30)
      .map((x) => x.f)
  }, [q, list, recent])
  const canCreate = q.trim() && !results.some((f) => titleOf(f.path).toLowerCase() === q.trim().toLowerCase())
  const count = results.length + (canCreate ? 1 : 0)
  const choose = (n: number, tab: boolean) => {
    if (n >= count) return
    onClose()
    results[n] ? onOpen(results[n].path, tab) : onCreate(q.trim(), tab)
  }
  return (
    <Modal onClose={onClose} className="palette" label="Open a note">
      <Picker
        q={q}
        setQ={(v) => {
          setQ(v)
          setI(0)
        }}
        i={i}
        setI={setI}
        count={count}
        choose={choose}
        placeholder="Open or create a note"
      />
      <ul role="listbox" id="picks">
        {results.map((f, n) => (
          <Option key={f.path} on={n === i} hover={() => setI(n)} pick={(tab) => choose(n, tab)}>
            <span>{isMarkdown(f.path) ? titleOf(f.path) : basename(f.path)}</span>
            <small>{dirname(f.path)}</small>
          </Option>
        ))}
        {canCreate && (
          <Option
            on={i === results.length}
            hover={() => setI(results.length)}
            pick={(tab) => choose(results.length, tab)}
          >
            <span>Create “{q.trim()}”</span>
          </Option>
        )}
      </ul>
    </Modal>
  )
}

export function Search({
  initial,
  saved,
  searches,
  toggle,
  list,
  daily,
  save,
  onOpen,
  onClose,
}: {
  initial: string
  saved?: SavedSearch
  searches: SavedSearch[]
  toggle: (s: SavedSearch) => void
  list: FileInfo[]
  daily: DailyNames
  /** Saves the open note, so what was just typed is found too. */
  save: () => Promise<void>
  onOpen: (p: string, offset: number | undefined, tab: boolean) => void
  onClose: () => void
}) {
  const [q, setQ] = useState(initial)
  const [i, setI] = useState(0)
  const [hits, setHits] = useState<SearchHit[]>([])
  const [ran, setRan] = useState('')
  const [when, setWhen] = useState(saved?.when ?? '')
  const [filter, setFilter] = useState(() => (saved ? datedFilter(saved.filter, when) : NO_FILTER))
  const current = { q: q.trim(), filter, when }
  const exists = searches.some((s) => searchKey(s) === searchKey(current))
  useEffect(() => {
    let live = true
    const t = setTimeout(async () => {
      await save().catch(() => {})
      const r = q.trim() ? await api.search(q, filter).catch(() => []) : []
      if (!live) return
      setHits(r)
      setRan(q.trim())
      setI(0)
    }, 80)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [q, filter, save])
  const flat: { path: string; m: SearchHit['matches'][number] | null }[] = hits.flatMap((h) =>
    (h.matches.length ? h.matches : [null]).map((m) => ({ path: h.path, m })),
  )
  const choose = (n: number, tab: boolean) => {
    const x = flat[n]
    if (!x) return
    onClose()
    onOpen(x.path, x.m?.offset, tab)
  }
  let n = -1
  return (
    <Modal onClose={onClose} className="palette" label="Search notes">
      <Picker q={q} setQ={setQ} i={i} setI={setI} count={flat.length} choose={choose} placeholder="Search every note" />
      <Filters
        when={when}
        setWhen={setWhen}
        action={
          <button disabled={!q.trim()} onClick={() => toggle(current)}>
            {exists ? 'Remove saved search' : 'Save search'}
          </button>
        }
        list={list}
        daily={daily}
        filter={filter}
        setFilter={setFilter}
      />
      <ul role="listbox" id="picks">
        {hits.map((h) => (
          <li key={h.path} role="group">
            <p className="hit-title">
              {titleOf(h.path)} <small>{dirname(h.path)}</small>
            </p>
            <ul>
              {(h.matches.length ? h.matches : [null]).map((m) => {
                n++
                const at = n
                return (
                  <Option key={at} on={at === i} hover={() => setI(at)} pick={(tab) => choose(at, tab)}>
                    {m ? (
                      <span className="snippet">
                        {m.text.slice(0, m.from)}
                        <mark>{m.text.slice(m.from, m.to)}</mark>
                        {m.text.slice(m.to)}
                      </span>
                    ) : (
                      <span className="snippet">Matches the title</span>
                    )}
                  </Option>
                )
              })}
            </ul>
          </li>
        ))}
        {hits.length === SEARCH_LIMIT && (
          <li className="none">
            Only the first {SEARCH_LIMIT} notes are shown. Add a word or a filter to narrow it down.
          </li>
        )}
        {ran && !hits.length && (
          <li className="none">
            Nothing found for {ran}
            {filter === NO_FILTER ? '.' : ' with these filters.'}
          </li>
        )}
        {!ran && (
          <li className="none">
            Put words in "quotes" to find them together, or type a #tag. Daily notes are dated by their day, other notes
            by when they last changed.
          </li>
        )}
      </ul>
    </Modal>
  )
}

/** Every tag, to look through or search by. */
export function Tags({
  save,
  onPick,
  onClose,
}: {
  save: () => Promise<void>
  onPick: (tag: string) => void
  onClose: () => void
}) {
  const [q, setQ] = useState('')
  const [i, setI] = useState(0)
  const [tags, setTags] = useState<TagInfo[] | null>(null)
  useEffect(() => {
    void save()
      .catch(() => {})
      .then(() => api.tags())
      .then(setTags, () => setTags([]))
  }, [save])
  const want = fold(q.trim().replace(/^#/, ''))
  const shown = (tags ?? []).filter((t) => fold(t.name).includes(want))
  const choose = (n: number) => shown[n] && onPick(`#${shown[n].name}`)
  return (
    <Modal onClose={onClose} className="palette" label="Tags">
      <Picker
        q={q}
        setQ={(v) => {
          setQ(v)
          setI(0)
        }}
        i={i}
        setI={setI}
        count={shown.length}
        choose={choose}
        placeholder="Find a tag"
      />
      <ul role="listbox" id="picks">
        {shown.map((t, n) => {
          const depth = want ? 0 : t.name.split('/').length - 1
          return (
            <Option key={t.name} on={n === i} hover={() => setI(n)} pick={() => choose(n)}>
              <span className="tag-name" style={{ paddingLeft: depth * 18 }}>
                #{depth ? t.name.slice(t.name.lastIndexOf('/') + 1) : t.name}
              </span>
              <small className="tag-count">
                {t.count.toLocaleString()} note{t.count === 1 ? '' : 's'}
              </small>
            </Option>
          )
        })}
        {tags && !shown.length && (
          <li className="none">
            {tags.length ? 'No tag like that.' : 'No tags yet. Write #something in a note to tag it.'}
          </li>
        )}
      </ul>
    </Modal>
  )
}

const DATES = [
  ['', 'Any date'],
  ['week', 'Past week'],
  ['month', 'Past month'],
  ['year', 'Past year'],
] as const

/** Narrows a search to a folder or some dates. */
function Filters({
  when,
  setWhen,
  action,
  list,
  daily,
  filter,
  setFilter,
}: {
  list: FileInfo[]
  daily: DailyNames
  when: string
  setWhen: (when: string) => void
  action: React.ReactNode
  filter: SearchFilter
  setFilter: (f: SearchFilter) => void
}) {
  const { folders, years } = useMemo(() => {
    const folders = new Set<string>()
    const years = new Set<number>()
    for (const f of list) {
      if (!isMarkdown(f.path) || isHidden(f.path)) continue
      for (let d = dirname(f.path); d; d = dirname(d)) folders.add(d)
      years.add((dateOfDaily(daily, f.path) ?? new Date(f.time)).getFullYear())
    }
    return {
      folders: [...folders].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
      years: [...years].sort((a, b) => b - a),
    }
  }, [list, daily.dailyFolder, daily.dailyFormat])
  const change = (patch: Partial<SearchFilter>) => {
    const next = { ...filter, ...patch }
    setFilter(next.folder || next.from || next.to ? next : NO_FILTER)
  }
  const pickDates = (w: string) => {
    setWhen(w)
    if (w !== 'custom') change(datedFilter(filter, w))
  }
  return (
    <div className="filters">
      <select aria-label="Folder" value={filter.folder} onChange={(e) => change({ folder: e.target.value })}>
        <option value="">All folders</option>
        {filter.folder && !folders.includes(filter.folder) && <option>{filter.folder}</option>}
        {folders.map((f) => (
          <option key={f}>{f}</option>
        ))}
      </select>
      <select aria-label="Dates" value={when} onChange={(e) => pickDates(e.target.value)}>
        {DATES.map(([v, label]) => (
          <option key={v} value={v}>
            {label}
          </option>
        ))}
        {years.map((y) => (
          <option key={y} value={y}>
            {y}
          </option>
        ))}
        <option value="custom">Between…</option>
      </select>
      {when === 'custom' && (
        <div className="between">
          <input type="date" aria-label="From" value={filter.from} onChange={(e) => change({ from: e.target.value })} />
          <span>to</span>
          <input type="date" aria-label="To" value={filter.to} onChange={(e) => change({ to: e.target.value })} />
        </div>
      )}
      {action}
    </div>
  )
}

function Picker({
  q,
  setQ,
  i,
  setI,
  count,
  choose,
  placeholder,
}: {
  q: string
  setQ: (q: string) => void
  i: number
  setI: (i: number) => void
  count: number
  choose: (i: number, tab: boolean) => void
  placeholder: string
}) {
  return (
    <input
      autoFocus
      role="combobox"
      aria-expanded="true"
      aria-controls="picks"
      aria-label={placeholder}
      placeholder={placeholder}
      spellCheck={false}
      value={q}
      onChange={(e) => setQ(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'ArrowDown') setI(count ? (i + 1) % count : 0)
        else if (e.key === 'ArrowUp') setI(count ? (i - 1 + count) % count : 0)
        else if (e.key === 'Enter' && !e.nativeEvent.isComposing) choose(i, wantsTab(e))
        else return
        e.preventDefault()
      }}
    />
  )
}

function Option({
  on,
  hover,
  pick,
  children,
}: {
  on: boolean
  hover: () => void
  pick: (tab: boolean) => void
  children: React.ReactNode
}) {
  const ref = useRef<HTMLLIElement>(null)
  useEffect(() => {
    if (on) ref.current?.scrollIntoView({ block: 'nearest' })
  }, [on])
  return (
    <li
      ref={ref}
      role="option"
      aria-selected={on}
      className={`option ${on ? 'on' : ''}`}
      onMouseMove={() => !on && hover()}
      onClick={(e) => pick(wantsTab(e))}
      onAuxClick={(e) => e.button === 1 && pick(true)}
    >
      {children}
    </li>
  )
}

export interface Command {
  label: string
  shortcut?: string
  run(): void
}

export function Commands({ commands, onClose }: { commands: Command[]; onClose(): void }) {
  const [q, setQ] = useState('')
  const [i, setI] = useState(0)
  const matches = commands
    .map((c) => ({ ...c, score: q.trim() ? fuzzy(q.trim(), c.label) : 0 }))
    .filter((c) => c.score >= 0)
    .sort((a, b) => b.score - a.score)
  const choose = (n: number) => {
    const c = matches[n]
    if (!c) return
    onClose()
    c.run()
  }
  return (
    <Modal onClose={onClose} className="palette" label="Command palette">
      <Picker
        q={q}
        setQ={(v) => {
          setQ(v)
          setI(0)
        }}
        i={i}
        setI={setI}
        count={matches.length}
        choose={choose}
        placeholder="Find a command"
      />
      <ul role="listbox" id="picks">
        {matches.map((c, n) => (
          <Option key={c.label} on={i === n} hover={() => setI(n)} pick={() => choose(n)}>
            <span>{c.label}</span>
            <small>{c.shortcut}</small>
          </Option>
        ))}
      </ul>
      {!matches.length && <p className="none">No matching commands</p>}
    </Modal>
  )
}
