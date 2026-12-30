import { useEffect, useState } from 'react'
import { isMarkdown } from '../shared/paths.ts'
import { api } from './api.ts'
import { Modal } from './ui.tsx'

export function Recovery({ onClose, onRestore }: { onClose(): void; onRestore(path: string): void }) {
  const [backups, setBackups] = useState<{ path: string; time: number }[]>([])
  const [source, setSource] = useState('')
  const [password, setPassword] = useState('')
  const [files, setFiles] = useState<string[] | null>(null)
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState('')
  const [text, setText] = useState('')
  const [busy, setBusy] = useState('Loading backups…')
  const [error, setError] = useState('')
  useEffect(() => {
    void api
      .listBackups()
      .then((list) => {
        setBackups(list)
        setSource(list[0]?.path ?? '')
        if (!list.length) setError('No backups of this vault were found in the backup folder.')
      })
      .catch((e) => setError(e.message))
      .finally(() => setBusy(''))
    return () => void api.closeBackup().catch(() => {})
  }, [])
  const matches = files?.filter((p) => p.toLowerCase().includes(query.toLowerCase()))
  const path = matches?.includes(selected) ? selected : matches?.[0]
  useEffect(() => {
    let live = true
    setText('')
    if (path && isMarkdown(path))
      void api.backupText(path).then(
        (t) => live && setText(t),
        (e) => live && setText(e.message),
      )
    return () => void (live = false)
  }, [path])
  const inspect = async () => {
    setError('')
    setBusy('Checking files…')
    try {
      setFiles(await api.inspectBackup(source, password))
      setPassword('')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy('')
    }
  }
  const restore = async () => {
    if (!path) return
    setError('')
    setBusy('Restoring…')
    try {
      onRestore(await api.recoverFile(path))
    } catch (e) {
      setError((e as Error).message)
      setBusy('')
    }
  }
  return (
    <Modal
      label="Browse backups"
      className={files ? 'wide recovery' : 'small recovery'}
      onClose={() => (!files ? onClose() : !busy && onClose())}
    >
      <h2>Browse backups</h2>
      {!files ? (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (!busy && source) void inspect()
          }}
        >
          <p>
            Choose a backup to verify its current files and preview notes. This needs temporary space for an encrypted
            copy.
          </p>
          <label className="field">
            Backup date
            <select required value={source} disabled={!!busy} onChange={(e) => setSource(e.target.value)}>
              {backups.map((b) => (
                <option key={b.path} value={b.path}>
                  {new Date(b.time).toLocaleString()}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Password when backed up
            <input
              autoFocus
              type="password"
              required
              autoComplete="off"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          <div className="actions">
            <button type="button" onClick={onClose}>
              Cancel
            </button>
            <button className="primary" disabled={!!busy || !source}>
              {busy || 'Verify and browse'}
            </button>
          </div>
        </form>
      ) : (
        <>
          <p>
            Files checked · {new Date(backups.find((b) => b.path === source)!.time).toLocaleString()}. Existing files
            keep their names. Restored copies get a number if needed.
          </p>
          <input
            autoFocus
            placeholder="Filter files"
            aria-label="Filter files"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="history">
            <ul>
              {matches?.map((p) => (
                <li key={p}>
                  <button className={path === p ? 'on' : ''} onClick={() => setSelected(p)}>
                    {p}
                  </button>
                </li>
              ))}
            </ul>
            <pre tabIndex={0}>
              {!path ? 'No matching files' : isMarkdown(path) ? text : 'No preview for this file type.'}
            </pre>
          </div>
          <div className="actions">
            <button
              disabled={!!busy}
              onClick={() => {
                setFiles(null)
                setQuery('')
                setSelected('')
                void api.closeBackup().catch(() => {})
              }}
            >
              Choose another backup
            </button>
            <button disabled={!!busy} onClick={onClose}>
              Close
            </button>
            <button className="primary" disabled={!!busy || !path} onClick={() => void restore()}>
              {busy || 'Restore a copy'}
            </button>
          </div>
        </>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </Modal>
  )
}
