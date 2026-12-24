import { useEffect, useState } from 'react'
import type { ImportResult, ObsidianVault } from '../shared/types.ts'
import { api, on } from './api.ts'
import { Modal } from './ui.tsx'

const count = (n: number, one: string, many = one + 's') => `${n.toLocaleString()} ${n === 1 ? one : many}`
const place = (folder: string) => (folder ? `“${folder}”` : 'the top of the vault')

export function ImportDialog({ onClose }: { onClose: () => void }) {
  const [vaults, setVaults] = useState<ObsidianVault[] | null>(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [result, setResult] = useState<ImportResult | null>(null)
  useEffect(() => void api.obsidianVaults().then(setVaults, () => setVaults([])), [])
  // Progress can arrive after the work is done; it mustn't make the dialog busy again.
  useEffect(() => on('progress', (p) => p && setBusy((b) => b && `${p.label} ${p.done} of ${p.total}`)), [])
  const run = async (path?: string) => {
    setError('')
    setBusy(path ? 'Importing…' : 'Choosing a folder…')
    try {
      const r = await api.importFolder(path)
      if (r) setResult(r)
    } catch (e) {
      setError((e as Error).message)
    }
    setBusy('')
  }
  if (!vaults) return null
  return (
    <Modal onClose={() => !busy && onClose()} className="import" label="Import notes">
      <h2>Import notes</h2>
      {result ? (
        <div role="status">
          <p>
            Imported {count(result.added, 'file')}, in the same folders.
            {result.skipped > 0 && ` ${count(result.skipped, 'was', 'were')} already here.`}
          </p>
          {result.dailyFolder !== null &&
            result.dailyFolder !== result.keptFolder &&
            (result.keptFolder === null ? (
              <p>Daily notes will go in {place(result.dailyFolder)}, as in Obsidian.</p>
            ) : (
              <p>
                Obsidian kept daily notes in {place(result.dailyFolder)}. This vault already has some in{' '}
                {place(result.keptFolder)}, so the calendar still uses those. To switch, open Settings, then Daily
                notes.
              </p>
            ))}
          {result.otherFormat && (
            <p>
              Obsidian names its daily notes “{result.otherFormat}”. They’re all here under those names, but the
              calendar won’t show them while this vault uses another date format.
            </p>
          )}
          {result.failed.length > 0 && (
            <p className="error">
              {count(result.failed.length, 'file')} couldn’t be read: {result.failed.slice(0, 5).join(', ')}
              {result.failed.length > 5 && '…'}
            </p>
          )}
          <p>
            The original folder is unchanged and still not encrypted. Delete it yourself once you’re sure you no longer
            need it.
          </p>
        </div>
      ) : (
        <>
          <p>
            Copies a folder of markdown, with everything inside it, and keeps the same subfolders. The originals aren’t
            changed.
          </p>
          {vaults.length > 0 && <h3>Obsidian vaults on this computer</h3>}
          {vaults.length > 0 && (
            <ul className="vaults">
              {vaults.map((v) => (
                <li key={v.path}>
                  <button className="vault" disabled={!!busy} onClick={() => void run(v.path)}>
                    <strong>{v.name}</strong>
                    <span>{v.path}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        {!result && (
          <button disabled={!!busy} onClick={() => void run()}>
            Choose a folder…
          </button>
        )}
        <button className={result ? 'primary' : ''} disabled={!!busy} onClick={onClose}>
          {busy || (result ? 'Done' : 'Cancel')}
        </button>
      </div>
    </Modal>
  )
}
