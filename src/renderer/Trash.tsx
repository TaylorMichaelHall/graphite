import { useEffect, useMemo, useState } from 'react'
import { dirname, isMarkdown, titleOf } from '../shared/paths.ts'
import type { DeletedInfo } from '../shared/types.ts'
import { api } from './api.ts'
import { ago, ask, isMac, Modal } from './ui.tsx'

/** Deleted notes: look at them, put them back, or erase them for good. */
export function Trash({
  list,
  syncing,
  onRestore,
  onClose,
}: {
  list: DeletedInfo[]
  syncing: boolean
  onRestore: (paths: string[]) => Promise<void>
  onClose: () => void
}) {
  const [filter, setFilter] = useState('')
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set())
  const [at, setAt] = useState<string | null>(null)
  const [anchor, setAnchor] = useState<string | null>(null)
  const [preview, setPreview] = useState('')
  const [error, setError] = useState('')
  const shown = useMemo(
    () => list.filter((d) => d.path.toLowerCase().includes(filter.trim().toLowerCase())),
    [list, filter],
  )
  // Only what's showing counts, so nothing out of sight gets erased.
  const picked = shown.filter((d) => chosen.has(d.path))
  const cursor = shown.find((d) => d.path === at)

  useEffect(() => {
    let live = true
    setPreview('')
    if (!cursor) return
    if (!isMarkdown(cursor.path)) setPreview('No preview for this kind of file.')
    else
      api.versionText(cursor.blob).then(
        (t) => live && setPreview(t),
        () => live && setPreview('The text isn’t on this device.'),
      )
    return () => void (live = false)
  }, [cursor?.blob, cursor?.path])

  const pick = (i: number, extend: boolean, toggle: boolean) => {
    const d = shown[Math.max(0, Math.min(shown.length - 1, i))]
    if (!d) return
    setAt(d.path)
    document.getElementById(`trash-${shown.indexOf(d)}`)?.scrollIntoView({ block: 'nearest' })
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

  const act = async (fn: () => Promise<unknown>) => {
    setError('')
    try {
      await fn()
      setChosen(new Set())
    } catch (e) {
      setError((e as Error).message)
    }
  }
  const restore = () => act(() => onRestore(picked.map((d) => d.path)))
  const erase = (items: DeletedInfo[], all = false) => {
    if (!items.length) return
    const paths = items.map((d) => d.path)
    const one = items.length === 1 && !all
    void ask({
      title: all
        ? `Empty the trash (${paths.length} file${paths.length === 1 ? '' : 's'})?`
        : one
          ? `Delete ${name(items[0]!)} forever?`
          : `Delete ${paths.length} files forever?`,
      body:
        (paths.length === 1 ? 'It and its earlier versions' : 'They and their earlier versions') +
        ' can’t be brought back on any of your devices.' +
        (syncing ? ' The encrypted copies in your bucket are removed at least two weeks later.' : ''),
      confirm: 'Delete forever',
      danger: true,
      run: () => api.erase(paths),
    }).then((v) => v !== null && setChosen(new Set()))
  }

  return (
    <Modal onClose={onClose} className="wide" label="Trash">
      <div className="trash-head">
        <h2>Trash</h2>
        {list.length > 0 && (
          <>
            <input
              type="search"
              placeholder="Filter"
              aria-label="Filter the trash"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
            <button className="danger-text" onClick={() => erase(list, true)}>
              Empty trash
            </button>
          </>
        )}
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!list.length ? (
        <p>The trash is empty. Notes you delete stay here until you put them back or delete them forever.</p>
      ) : (
        <div className="history trash">
          <div
            role="listbox"
            aria-label="Deleted files"
            aria-multiselectable="true"
            aria-activedescendant={cursor && `trash-${shown.indexOf(cursor)}`}
            tabIndex={0}
            onKeyDown={(e) => {
              const i = cursor ? shown.indexOf(cursor) : -1
              if (e.key === 'ArrowDown') pick(i + 1, e.shiftKey, false)
              else if (e.key === 'ArrowUp') pick(i - 1, e.shiftKey, false)
              else if (e.key === 'Delete') erase(picked)
              else if ((isMac ? e.metaKey : e.ctrlKey) && e.key.toLowerCase() === 'a')
                setChosen(new Set(shown.map((d) => d.path)))
              else return
              e.preventDefault()
            }}
          >
            {shown.map((d, i) => (
              <div
                key={d.path}
                id={`trash-${i}`}
                role="option"
                aria-selected={chosen.has(d.path)}
                className={chosen.has(d.path) ? 'on' : ''}
                title={d.path}
                onClick={(e) => pick(i, e.shiftKey, e.ctrlKey || e.metaKey)}
              >
                <strong>{name(d)}</strong>
                <span>{[dirname(d.path), ago(d.time)].filter(Boolean).join(' · ')}</span>
              </div>
            ))}
            {!shown.length && <p>Nothing matches.</p>}
          </div>
          <pre tabIndex={0}>{cursor ? preview : 'Select a note to read it.'}</pre>
        </div>
      )}
      <div className="actions">
        <button onClick={onClose}>Close</button>
        {list.length > 0 && (
          <>
            <button className="danger-text" disabled={!picked.length} onClick={() => erase(picked)}>
              Delete forever
            </button>
            <button className="primary" disabled={!picked.length} onClick={() => void restore()}>
              {picked.length > 1 ? `Restore ${picked.length} files` : 'Restore'}
            </button>
          </>
        )}
      </div>
    </Modal>
  )
}

const name = (d: DeletedInfo) => (isMarkdown(d.path) ? titleOf(d.path) : d.path.slice(d.path.lastIndexOf('/') + 1))
