import { useEffect, useState } from 'react'
import { isImage } from '../shared/paths.ts'
import type { FileInfo, UnusedMedia } from '../shared/types.ts'
import { api } from './api.ts'
import { Pictures } from './NoteView.tsx'
import { nameOf, PickList, usePicks } from './PickList.tsx'
import { bytes, Modal } from './ui.tsx'

const NONE: FileInfo[] = []

/** Pictures and other media no note uses: look at them, and move them to the trash. */
export function Unused({
  list,
  save,
  onTrash,
  onClose,
}: {
  /** Every file. When it changes, it's time to look again. */
  list: FileInfo[]
  save: () => Promise<void>
  onTrash: (paths: string[]) => Promise<void>
  onClose: () => void
}) {
  const [found, setFound] = useState<UnusedMedia | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const files = found?.files ?? NONE
  const picks = usePicks(files)
  const { picked, cursor } = picks

  useEffect(() => {
    let live = true
    save()
      .then(() => api.unused())
      .then(
        (x) => live && setFound(x),
        (e) => live && setError(e.message),
      )
    return () => void (live = false)
  }, [list])

  const trash = async () => {
    if (!picked.length || busy) return
    setError('')
    setBusy(true)
    try {
      await onTrash(picked.map((f) => f.path))
      picks.clear()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const size = (all: FileInfo[]) => bytes(all.reduce((n, f) => n + f.size, 0))

  return (
    <Modal onClose={onClose} className="wide" label="Unused media">
      <div className="trash-head">
        <h2>Unused media</h2>
        {files.length > 0 && (
          <>
            <input
              type="search"
              placeholder="Filter"
              aria-label="Filter unused media"
              value={picks.filter}
              onChange={(e) => picks.setFilter(e.target.value)}
            />
            <button onClick={picks.pickAll}>Select all</button>
          </>
        )}
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {found && found.unread.length > 0 && (
        <p className="error">
          {found.unread.length === 1
            ? `“${nameOf(found.unread[0]!)}” can’t be read, so files it uses may be listed here.`
            : `${found.unread.length} notes can’t be read, so files they use may be listed here.`}
        </p>
      )}
      {!found ? (
        !error && <p role="status">Looking through your notes…</p>
      ) : !files.length ? (
        <p>Every picture, recording, video and PDF is used in a note.</p>
      ) : (
        <>
          <p>
            {files.length === 1 ? 'One file isn’t' : `${files.length.toLocaleString()} files aren’t`} used in any note (
            {size(files)}). Notes in the trash and earlier versions of notes may still use them.
          </p>
          <div className="history trash">
            <PickList picks={picks} label="Unused files" detail={(f) => bytes(f.size)} onDelete={() => void trash()} />
            <Preview file={cursor} />
          </div>
        </>
      )}
      <div className="actions">
        <button onClick={onClose}>Close</button>
        {files.length > 0 && (
          <button className="primary" disabled={!picked.length || busy} onClick={() => void trash()}>
            {picked.length > 1 ? `Move ${picked.length} files to trash` : 'Move to trash'}
          </button>
        )}
      </div>
    </Modal>
  )
}

function Preview({ file }: { file: FileInfo | undefined }) {
  const [url, setUrl] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    setUrl(null)
    setFailed(false)
    if (!file || !isImage(file.path)) return
    let live = true
    const pictures = new Pictures()
    void pictures.get(file.path).then((u) => live && (u ? setUrl(u) : setFailed(true)))
    return () => {
      live = false
      pictures.clear()
    }
  }, [file?.path, file?.blob])
  return (
    <div className="picture-preview">
      {!file
        ? 'Select a file to see it.'
        : !isImage(file.path)
          ? 'No preview for this kind of file.'
          : failed
            ? 'This picture can’t be shown.'
            : url && <img src={url} alt={nameOf(file.path)} onError={() => setFailed(true)} />}
    </div>
  )
}
