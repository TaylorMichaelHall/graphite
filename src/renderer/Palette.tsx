import { useEffect, useMemo, useRef, useState } from 'react'
import { basename, dirname, isHidden, isMarkdown, titleOf } from '../shared/paths.ts'
import type { FileInfo, SearchHit } from '../shared/types.ts'
import { api } from './api.ts'
import { Modal } from './ui.tsx'

/** Scores a loose match, or returns -1. Runs of letters and word starts count for more. */
export function fuzzy(query: string, text: string): number {
  const q = query.toLowerCase()
  const t = text.toLowerCase()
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
  onOpen: (p: string) => void
  onCreate: (name: string) => void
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
  const choose = (n: number) => {
    if (n >= count) return
    onClose()
    results[n] ? onOpen(results[n].path) : onCreate(q.trim())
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
          <Option key={f.path} on={n === i} hover={() => setI(n)} pick={() => choose(n)}>
            <span>{isMarkdown(f.path) ? titleOf(f.path) : basename(f.path)}</span>
            <small>{dirname(f.path)}</small>
          </Option>
        ))}
        {canCreate && (
          <Option on={i === results.length} hover={() => setI(results.length)} pick={() => choose(results.length)}>
            <span>Create “{q.trim()}”</span>
          </Option>
        )}
      </ul>
    </Modal>
  )
}

export function Search({
  initial,
  onOpen,
  onClose,
}: {
  initial: string
  onOpen: (p: string, offset?: number) => void
  onClose: () => void
}) {
  const [q, setQ] = useState(initial)
  const [i, setI] = useState(0)
  const [hits, setHits] = useState<SearchHit[]>([])
  const [ran, setRan] = useState('')
  useEffect(() => {
    let live = true
    const t = setTimeout(async () => {
      const r = q.trim() ? await api.search(q).catch(() => []) : []
      if (!live) return
      setHits(r)
      setRan(q.trim())
      setI(0)
    }, 80)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [q])
  const flat: { path: string; m: SearchHit['matches'][number] | null }[] = hits.flatMap((h) =>
    (h.matches.length ? h.matches : [null]).map((m) => ({ path: h.path, m })),
  )
  const choose = (n: number) => {
    const x = flat[n]
    if (!x) return
    onClose()
    onOpen(x.path, x.m?.offset)
  }
  let n = -1
  return (
    <Modal onClose={onClose} className="palette" label="Search notes">
      <Picker q={q} setQ={setQ} i={i} setI={setI} count={flat.length} choose={choose} placeholder="Search every note" />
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
                  <Option key={at} on={at === i} hover={() => setI(at)} pick={() => choose(at)}>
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
        {ran && !hits.length && <li className="none">Nothing found for “{ran}”.</li>}
      </ul>
    </Modal>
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
  choose: (i: number) => void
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
        else if (e.key === 'Enter' && !e.nativeEvent.isComposing) choose(i)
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
  pick: () => void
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
      onClick={pick}
    >
      {children}
    </li>
  )
}
