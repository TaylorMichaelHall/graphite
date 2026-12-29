import { useEffect, useState } from 'react'
import { basename, titleOf } from '../shared/paths.ts'
import type { ExportFormat, ExportScope } from '../shared/types.ts'
import { api, on } from './api.ts'
import { Modal } from './ui.tsx'
import { MIN_PASSWORD, WeakPassword } from './WeakPassword.tsx'

const FORMATS: { id: ExportFormat; name: string; one: string | null; many: string; vaultOnly?: boolean }[] = [
  {
    id: 'markdown',
    name: 'Markdown',
    one: 'The note as a plain .md file',
    many: 'A folder of .md files and pictures, laid out as they are here',
  },
  { id: 'markdown-zip', name: 'Markdown in a zip', one: 'The note and its pictures', many: 'The same, as one file' },
  {
    id: '7z',
    name: 'Encrypted archive',
    one: 'The note and its pictures in a .7z with its own password',
    many: 'Plain .md files and pictures in a .7z with its own password. Opens without Graphite',
  },
  {
    id: 'html',
    name: 'Web page',
    one: 'One page with its pictures built in',
    many: 'A folder of linked pages with a contents page',
  },
  { id: 'pdf', name: 'PDF', one: 'For printing or sending', many: 'One document, each note on a new page' },
  {
    id: 'docx',
    name: 'Word document',
    one: 'Opens in Word, LibreOffice and Google Docs',
    many: 'One document, each note on a new page',
  },
  {
    id: 'json',
    name: 'JSON',
    one: 'Text, tags, links and dates, for scripts',
    many: 'Text, tags, links and dates, for scripts',
  },
  {
    id: 'backup',
    name: 'Graphite backup',
    one: null,
    many: 'The vault as it’s stored, with its history. Opens only in Graphite, with your vault password',
    vaultOnly: true,
  },
]

const reveal = (el: HTMLElement | null) => el?.scrollIntoView({ block: 'nearest' })

export function ExportDialog({ scope, vault, onClose }: { scope: ExportScope; vault: string; onClose: () => void }) {
  const [format, setFormat] = useState<ExportFormat>('markdown')
  const [standardLinks, setStandardLinks] = useState(false)
  const [password, setPassword] = useState('')
  const [again, setAgain] = useState('')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [done, setDone] = useState('')
  // Progress can arrive after the work is done; it mustn't make the dialog busy again.
  useEffect(
    () =>
      on('progress', (p) => p && setBusy((b) => b && (p.total ? `Exporting ${p.done} of ${p.total}` : 'Exporting…'))),
    [],
  )
  const single = scope.kind === 'note'
  const what =
    scope.kind === 'vault'
      ? `everything in ${vault}`
      : single
        ? titleOf(scope.path)
        : `the folder ${basename(scope.path)}`
  const run = async (e: React.FormEvent) => {
    e.preventDefault()
    if (format === '7z') {
      if (password.length < MIN_PASSWORD) return setError('Use at least 8 characters. A few unrelated words work well.')
      if (password !== again) return setError('The two passwords don’t match.')
    }
    setBusy('Exporting…')
    setError('')
    setDone('')
    try {
      const r = await api.export({ scope, format, standardLinks, password: format === '7z' ? password : undefined })
      if (r) setDone(`Exported ${r.count} ${r.count === 1 ? 'note' : 'notes'} to ${r.path}`)
    } catch (err) {
      setError((err as Error).message)
    }
    setBusy('')
  }
  return (
    <Modal onClose={() => !busy && onClose()} className="export" label="Export">
      <form onSubmit={run}>
        <h2>Export {what}</h2>
        <fieldset disabled={!!busy}>
          {FORMATS.filter((f) => !f.vaultOnly || scope.kind === 'vault').map((f) => (
            <label key={f.id} className="choice">
              <input
                type="radio"
                name="format"
                checked={format === f.id}
                onChange={() => {
                  setFormat(f.id)
                  setDone('')
                  setError('')
                }}
              />
              <strong>{f.name}</strong>
              <small>{single ? f.one : f.many}</small>
            </label>
          ))}
        </fieldset>
        {format.startsWith('markdown') && (
          <label className="choice">
            <input type="checkbox" checked={standardLinks} onChange={(e) => setStandardLinks(e.target.checked)} />
            <span>Convert [[links]] to standard markdown links</span>
          </label>
        )}
        {format === '7z' && (
          <div className="archive" ref={reveal}>
            <label className="field">
              <span>Password for this archive</span>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="new-password"
                disabled={!!busy}
                required
              />
            </label>
            <label className="field">
              <span>Password again</span>
              <input
                type="password"
                value={again}
                onChange={(e) => setAgain(e.target.value)}
                autoComplete="new-password"
                disabled={!!busy}
                required
              />
            </label>
            <WeakPassword password={password} />
            <p>Use a long password that isn’t your vault password. If you forget it, the archive can’t be opened.</p>
            <p>Opens with Ark or 7z on Linux, 7-Zip on Windows and Keka on a Mac. File names are encrypted too.</p>
          </div>
        )}
        {format !== 'backup' && format !== '7z' && (
          <p className="plain">The export isn’t encrypted. Anyone who can open the file can read it.</p>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {done && (
          <p role="status" className="path">
            {done}
          </p>
        )}
        <div className="actions">
          <button type="button" disabled={!!busy} onClick={onClose}>
            {done ? 'Done' : 'Cancel'}
          </button>
          <button className="primary" disabled={!!busy}>
            {busy || 'Export…'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
