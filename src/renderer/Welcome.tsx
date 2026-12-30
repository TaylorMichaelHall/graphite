import { useEffect, useRef, useState } from 'react'
import type { AppState, S3Config } from '../shared/types.ts'
import { api, on } from './api.ts'
import { emptyS3, S3Fields } from './S3Fields.tsx'
import { MIN_PASSWORD, WeakPassword } from './WeakPassword.tsx'

type Mode =
  | { kind: 'restore'; source: string }
  | { kind: 'unlock'; path: string; name: string }
  | { kind: 'create' }
  | { kind: 'clone' }
  | { kind: 'list' }

const nameOf = (p: string) => p.split(/[\\/]/).filter(Boolean).at(-1) ?? p

/** A pencil scribble that shades itself in as you type. */
function Scribble({ amount }: { amount: number }) {
  const points = Array.from({ length: 53 }, (_, i) => {
    const wobble = Math.sin(i * 2.3) * 2.2 + Math.sin(i * 5.1) * 1.4
    return `${4 + i * 5.9 + (i % 2 ? 9 : 0)},${i % 2 ? 4 + wobble : 40 + wobble}`
  }).join(' ')
  return (
    <svg className="scribble" viewBox="0 0 326 46" aria-hidden="true">
      <polyline points={points} pathLength={1} className="faint" />
      <polyline points={points} pathLength={1} style={{ strokeDashoffset: 1 - amount }} />
    </svg>
  )
}

export function Welcome({ state, reload, onOpen }: { state: AppState; reload: () => void; onOpen: () => void }) {
  const first = state.vaults.find((v) => v.exists)
  const [mode, setMode] = useState<Mode>(
    first ? { kind: 'unlock', path: first.path, name: first.name } : { kind: 'create' },
  )
  const [destination, setDestination] = useState('')
  const [folder, setFolder] = useState('')
  const [password, setPassword] = useState('')
  const [again, setAgain] = useState('')
  const [cfg, setCfg] = useState<S3Config>(emptyS3)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [progress, setProgress] = useState('')
  const pw = useRef<HTMLInputElement>(null)

  useEffect(() => void api.suggestFolder().then(setFolder), [])
  useEffect(
    () => on('sync', (s) => setProgress(s.progress ? `${s.progress.done} of ${s.progress.total} files` : '')),
    [],
  )
  useEffect(() => {
    setError('')
    setPassword('')
    setAgain('')
    if (mode.kind === 'unlock') pw.current?.focus()
  }, [mode])

  const attempt = async (label: string, fn: () => Promise<unknown>) => {
    setError('')
    setBusy(label)
    try {
      await fn()
      onOpen()
    } catch (e) {
      setError((e as Error).message)
      setBusy('')
      setTimeout(() => pw.current?.select())
    }
  }

  const browse = async () => {
    const f = await api.pickFolder('Choose where to keep the vault')
    if (!f) return
    if (f.kind === 'vault') setMode({ kind: 'unlock', path: f.path, name: nameOf(f.path) })
    else setFolder(f.path)
  }

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    if (busy) return
    if (mode.kind === 'unlock') return void attempt('Unlocking…', () => api.unlock(mode.path, password))
    if (mode.kind === 'restore')
      return void attempt('Verifying and restoring…', () => api.restoreVault(mode.source, destination, password))
    if (!folder.trim()) return setError('Choose a folder for the vault.')
    if (mode.kind === 'create') {
      if (password.length < MIN_PASSWORD) return setError('Use at least 8 characters. A few unrelated words work well.')
      if (password !== again) return setError('The two passwords don’t match.')
      return void attempt('Creating…', () => api.createVault(folder.trim(), password))
    }
    const off = on('sync', ({ progress: x }) => x && setBusy(`Downloading ${x.done} of ${x.total}…`))
    void attempt('Downloading…', () => api.cloneVault(folder.trim(), password, cfg)).finally(off)
  }

  const passwordField = (label: string, isNew = false) => (
    <label className="field">
      <span>{label}</span>
      <input
        ref={pw}
        type="password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        autoComplete={isNew ? 'new-password' : 'off'}
        required
      />
    </label>
  )
  const folderField = (
    <div className="field">
      <label htmlFor="folder">Folder on this computer</label>
      <div className="row">
        <input id="folder" value={folder} onChange={(e) => setFolder(e.target.value)} spellCheck={false} />
        <button type="button" onClick={browse}>
          Browse
        </button>
      </div>
    </div>
  )
  const go = (kind: 'create' | 'clone' | 'list') => () => setMode({ kind })
  const openOther = async () => {
    const f = await api.pickFolder('Choose a vault folder')
    if (f?.kind === 'vault') setMode({ kind: 'unlock', path: f.path, name: nameOf(f.path) })
    else if (f) setError('There’s no Graphite vault in that folder.')
  }

  return (
    <main className="welcome">
      <form onSubmit={submit} className={mode.kind}>
        {mode.kind === 'restore' && (
          <>
            <h1>Restore a backup</h1>
            <p className="path">{mode.source}</p>
            <p>Graphite will check the files and open a new copy with sync off. The backup stays intact.</p>
            <button
              type="button"
              disabled={!!busy}
              onClick={() =>
                void api
                  .recoveryParent()
                  .then((p) => p && setDestination(p))
                  .catch((e) => setError(e.message))
              }
            >
              Choose destination…
            </button>
            {destination && <p className="path">New folder inside {destination}</p>}
            {passwordField('Password when backed up')}
            <button className="primary" disabled={!destination || !!busy}>
              {busy || 'Restore and open copy'}
            </button>
          </>
        )}
        {mode.kind === 'unlock' && (
          <>
            <h1>{mode.name}</h1>
            <p className="path">{mode.path}</p>
            <Scribble amount={busy ? 1 : Math.min(password.length, 14) / 14} />
            {passwordField('Password')}
            <button className="primary" disabled={!!busy}>
              {busy || 'Unlock'}
            </button>
          </>
        )}
        {mode.kind === 'create' && (
          <>
            <h1>New vault</h1>
            <p>Your notes live in one folder, encrypted with a password only you know.</p>
            {folderField}
            {passwordField('Password', true)}
            <WeakPassword password={password} />
            <label className="field">
              <span>Password again</span>
              <input
                type="password"
                value={again}
                onChange={(e) => setAgain(e.target.value)}
                autoComplete="new-password"
                required
              />
            </label>
            <p className="caution">
              If you forget this password, nobody can recover your notes. Write it down somewhere safe.
            </p>
            <button className="primary" disabled={!!busy}>
              {busy || 'Create vault'}
            </button>
          </>
        )}
        {mode.kind === 'clone' && (
          <>
            <h1>Vault from S3</h1>
            <p>Download a vault that another of your devices syncs.</p>
            <S3Fields value={cfg} onChange={setCfg} />
            {folderField}
            {passwordField('Vault password')}
            <button className="primary" disabled={!!busy}>
              {busy ? `${busy} ${progress}` : 'Download vault'}
            </button>
          </>
        )}
        {mode.kind === 'list' && (
          <>
            <h1>Your vaults</h1>
            <ul className="vaults">
              {state.vaults.map((v) => (
                <li key={v.path}>
                  <button
                    type="button"
                    className="vault"
                    disabled={!v.exists}
                    onClick={() => setMode({ kind: 'unlock', path: v.path, name: v.name })}
                  >
                    <strong>{v.name}</strong>
                    <span>{v.exists ? v.path : `Not found at ${v.path}`}</span>
                  </button>
                  <button
                    type="button"
                    className="quiet"
                    title="The folder itself isn’t deleted"
                    onClick={() => void api.forgetVault(v.path).then(reload)}
                  >
                    Remove from list
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <nav>
          {mode.kind !== 'list' && state.vaults.length > (mode.kind === 'unlock' ? 1 : 0) && (
            <button type="button" onClick={go('list')}>
              Your vaults
            </button>
          )}
          {mode.kind !== 'create' && (
            <button type="button" onClick={go('create')}>
              New vault
            </button>
          )}
          <button type="button" onClick={openOther}>
            Open a folder
          </button>
          <button
            type="button"
            disabled={!!busy}
            onClick={() =>
              void api
                .pickFolder('Choose a dated Graphite backup')
                .then((f) => {
                  if (!f) return
                  if (f.kind !== 'vault') return setError('Choose the dated folder containing the backup.')
                  setDestination('')
                  setMode({ kind: 'restore', source: f.path })
                })
                .catch((e) => setError(e.message))
            }
          >
            Restore a backup
          </button>
          {mode.kind !== 'clone' && (
            <button type="button" onClick={go('clone')}>
              Get from S3
            </button>
          )}
        </nav>
      </form>
    </main>
  )
}
