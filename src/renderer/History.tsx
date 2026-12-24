import { useEffect, useState } from 'react'
import { isMarkdown, titleOf } from '../shared/paths.ts'
import type { VersionInfo } from '../shared/types.ts'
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
