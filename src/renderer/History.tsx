import { useEffect, useState } from 'react'
import { isMarkdown, titleOf } from '../shared/paths.ts'
import type { DeletedInfo, VersionInfo } from '../shared/types.ts'
import { api } from './api.ts'
import { ago, Modal } from './ui.tsx'

export function History({
  path,
  onClose,
  onRestored,
}: {
  path: string
  onClose: () => void
  onRestored: (p: string) => void
}) {
  const [versions, setVersions] = useState<(VersionInfo & { deviceName: string })[]>([])
  const [i, setI] = useState(0)
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  useEffect(
    () =>
      void api
        .history(path)
        .then((v) => setVersions(v.filter((x) => x.blob)))
        .catch((e) => setError(e.message)),
    [path],
  )
  const v = versions[i]
  useEffect(() => {
    let live = true
    if (v?.blob && isMarkdown(path))
      api.versionText(v.blob).then(
        (t) => live && setText(t),
        () => live && setText('This version isn’t on this device.'),
      )
    return () => void (live = false)
  }, [v?.blob])
  return (
    <Modal onClose={onClose} className="wide" label="Earlier versions">
      <h2>Versions of {titleOf(path)}</h2>
      {error && <p className="error">{error}</p>}
      <div className="history">
        <ul>
          {versions.map((x, n) => (
            <li key={n}>
              <button className={n === i ? 'on' : ''} onClick={() => setI(n)}>
                <strong>{n === 0 ? 'Current version' : ago(x.time)}</strong>
                <span>{x.deviceName}</span>
              </button>
            </li>
          ))}
        </ul>
        <pre tabIndex={0}>{isMarkdown(path) ? text : 'No preview for this kind of file.'}</pre>
      </div>
      <div className="actions">
        <button onClick={onClose}>Close</button>
        <button
          className="primary"
          disabled={!v?.blob || i === 0}
          onClick={() =>
            api.restore(path, v!.blob!).then(
              () => onRestored(path),
              (e) => setError(e.message),
            )
          }
        >
          Restore this version
        </button>
      </div>
    </Modal>
  )
}

export function Deleted({ onRestored }: { onRestored: (p: string) => void }) {
  const [list, setList] = useState<DeletedInfo[] | null>(null)
  const [error, setError] = useState('')
  const load = () => void api.deleted().then(setList)
  useEffect(load, [])
  if (!list) return null
  return (
    <>
      {error && <p className="error">{error}</p>}
      {!list.length && <p>Nothing has been deleted. When you delete a note it stays here so you can bring it back.</p>}
      <ul className="lines">
        {list.map((d) => (
          <li key={d.path}>
            <span>
              <strong>{d.path}</strong>
              <small>Deleted {ago(d.time)}</small>
            </span>
            <button
              onClick={() =>
                api.restore(d.path, d.blob).then(
                  () => {
                    load()
                    onRestored(d.path)
                  },
                  (e) => setError(e.message),
                )
              }
            >
              Restore
            </button>
          </li>
        ))}
      </ul>
    </>
  )
}
