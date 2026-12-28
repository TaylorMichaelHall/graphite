import { useEffect, useState } from 'react'
import { isMarkdown } from '../shared/paths.ts'
import type { DeletedInfo } from '../shared/types.ts'
import { api } from './api.ts'
import { nameOf, PickList, usePicks } from './PickList.tsx'
import { ago, ask, Modal } from './ui.tsx'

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
  const picks = usePicks(list)
  const { picked, cursor, clear } = picks
  const [preview, setPreview] = useState('')
  const [error, setError] = useState('')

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

  const act = async (fn: () => Promise<unknown>) => {
    setError('')
    try {
      await fn()
      clear()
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
          ? `Delete ${nameOf(items[0]!.path)} forever?`
          : `Delete ${paths.length} files forever?`,
      body:
        (paths.length === 1 ? 'It and its earlier versions' : 'They and their earlier versions') +
        ' can’t be brought back on any of your devices.' +
        (syncing ? ' The encrypted copies in your bucket are removed at least two weeks later.' : ''),
      confirm: 'Delete forever',
      danger: true,
      run: () => api.erase(paths),
    }).then((v) => v !== null && clear())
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
              value={picks.filter}
              onChange={(e) => picks.setFilter(e.target.value)}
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
          <PickList picks={picks} label="Deleted files" detail={(d) => ago(d.time)} onDelete={() => erase(picked)} />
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
