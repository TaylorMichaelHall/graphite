import { useEffect, useMemo, useState } from 'react'
import { lineDiff } from '../shared/diff.ts'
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
  const [compare, setCompare] = useState(-1)
  const [texts, setTexts] = useState<string[] | null>(null)
  const changes = useMemo(() => (texts?.length === 2 ? lineDiff(texts[0]!, texts[1]!) : null), [texts])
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
  const other = versions[compare]?.blob
  useEffect(() => {
    let live = true
    setTexts(null)
    setError('')
    if (v?.blob && isMarkdown(path)) {
      void Promise.all([api.versionText(v.blob), ...(other ? [api.versionText(other)] : [])]).then(
        (t) => live && setTexts(t),
        () => live && setError('A selected version isn’t available on this device.'),
      )
    }
    return () => void (live = false)
  }, [v?.blob, other])
  return (
    <Modal onClose={onClose} className="wide" label="Earlier versions">
      <h2>Versions of {titleOf(path)}</h2>
      {isMarkdown(path) && versions.length > 1 && (
        <div className="compare">
          <label>
            Compare selected version with{' '}
            <select value={compare} onChange={(e) => setCompare(Number(e.target.value))}>
              <option value={-1}>Preview only</option>
              {versions.map(
                (x, n) =>
                  n !== i && (
                    <option key={n} value={n}>
                      {n === 0 ? 'Current version' : new Date(x.time).toLocaleString() + ' · ' + x.deviceName}
                    </option>
                  ),
              )}
            </select>
          </label>
          {other && <small>− Removed · + Added</small>}
        </div>
      )}
      {error && <p className="error">{error}</p>}
      <div className="history">
        <ul>
          {versions.map((x, n) => (
            <li key={n}>
              <button
                className={n === i ? 'on' : ''}
                title={new Date(x.time).toLocaleString()}
                onClick={() => {
                  setI(n)
                  if (n === compare) setCompare(-1)
                  else if (n !== 0 && compare === -1) setCompare(0)
                }}
              >
                <strong>{n === 0 ? 'Current version' : ago(x.time)}</strong>
                <span>{x.deviceName}</span>
              </button>
            </li>
          ))}
        </ul>
        <pre key={i + '-' + compare} tabIndex={0}>
          {!isMarkdown(path)
            ? 'No preview for this kind of file.'
            : !texts
              ? error
                ? ''
                : 'Loading…'
              : texts.length === 1
                ? texts[0]
                : texts[0] === texts[1]
                  ? 'No text changes.'
                  : changes
                    ? changes.map((c, n) => (
                        <span className={c.kind} key={n}>
                          {c.text}
                        </span>
                      ))
                    : 'Too many lines to compare. Choose Preview only to read this version.'}
        </pre>
      </div>
      <div className="actions">
        <button onClick={onClose}>Close</button>
        <button
          className="primary"
          disabled={!v?.blob || i === 0 || (isMarkdown(path) && !texts)}
          onClick={() =>
            api.restore(path, v!.blob!).then(
              () => onRestored(path),
              (e) => setError(e.message),
            )
          }
        >
          Restore selected version
        </button>
      </div>
    </Modal>
  )
}
