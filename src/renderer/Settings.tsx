import { useEffect, useState } from 'react'
import type { Api } from '../shared/api.ts'
import { DAILY_FORMATS, dailyPath, parseFormat } from '../shared/daily.ts'
import type { BackupStatus, DeviceInfo, Settings as S, S3Config, SyncStatus, UpdateStatus } from '../shared/types.ts'
import { Appearance } from './Appearance.tsx'
import { api, on } from './api.ts'
import { emptyS3, S3Fields } from './S3Fields.tsx'
import { ago, ask, bytes, IconButton, Modal } from './ui.tsx'
import { MIN_PASSWORD, WeakPassword } from './WeakPassword.tsx'

export type Tab = 'appearance' | 'writing' | 'daily' | 'sync' | 'vault'
const TABS: [Tab, string][] = [
  ['appearance', 'Appearance'],
  ['writing', 'Writing'],
  ['daily', 'Daily notes'],
  ['sync', 'Sync'],
  ['vault', 'Vault'],
]

interface Props {
  tab: Tab
  setTab: (t: Tab) => void
  settings: S
  change: (patch: Partial<S>) => void
  showHidden: boolean
  setShowHidden: (v: boolean) => void
  sync: SyncStatus
  backup: BackupStatus | null
  update: UpdateStatus | null
  version: string
  onDailyFormat: (format: string) => Promise<void>
  onExport: () => void
  onImport: () => void
  onRecover: () => void
  onUnused: () => void
  onClose: () => void
}

export function Settings(p: Props) {
  return (
    <Modal onClose={p.onClose} className="settings" label="Settings">
      <nav aria-label="Settings sections">
        {TABS.map(([t, label]) => (
          <button key={t} className={p.tab === t ? 'on' : ''} aria-current={p.tab === t} onClick={() => p.setTab(t)}>
            {label}
          </button>
        ))}
        <small>Graphite {p.version}</small>
      </nav>
      <div className="pane">
        <header>
          <h2>{TABS.find(([t]) => t === p.tab)![1]}</h2>
          <IconButton icon="close" label="Close (Esc)" onClick={p.onClose} />
        </header>
        {p.tab === 'appearance' && <Appearance settings={p.settings} change={p.change} />}
        {p.tab === 'writing' && <Writing {...p} />}
        {p.tab === 'daily' && <Daily {...p} />}
        {p.tab === 'sync' && <Sync {...p} />}
        {p.tab === 'vault' && <VaultPane {...p} />}
      </div>
    </Modal>
  )
}

function Select<T extends string | number>({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: T
  options: [T, string][]
  onChange: (v: T) => void
}) {
  return (
    <label className="setting">
      <span>{label}</span>
      <select value={value} onChange={(e) => onChange(options.find(([v]) => String(v) === e.target.value)![0])}>
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </label>
  )
}

function Check({
  label,
  note,
  value,
  onChange,
}: {
  label: string
  note?: string
  value: boolean
  onChange: (v: boolean) => void
}) {
  return (
    <label className="setting check">
      <span>
        {label}
        {note && <small>{note}</small>}
      </span>
      <input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} />
    </label>
  )
}

/** Saves when you leave the field, not on each key. */
function TextSetting({
  label,
  note,
  value,
  placeholder,
  onChange,
}: {
  label: string
  note?: string
  value: string
  placeholder?: string
  onChange: (v: string) => void
}) {
  const [v, setV] = useState(value)
  useEffect(() => setV(value), [value])
  return (
    <label className="setting">
      <span>
        {label}
        {note && <small>{note}</small>}
      </span>
      <input
        value={v}
        placeholder={placeholder}
        spellCheck={false}
        onChange={(e) => setV(e.target.value)}
        onBlur={() => v !== value && onChange(v.trim())}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      />
    </label>
  )
}

const FONTS: [string, string][] = [
  ['sans', 'Atkinson Hyperlegible'],
  ['serif', 'Literata'],
  ['mono', 'Atkinson Mono'],
  ['other', 'Another installed font'],
]

function FontSetting({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const known = ['sans', 'serif', 'mono'].includes(value)
  const [other, setOther] = useState(!known)
  return (
    <>
      <Select
        label="Font"
        value={other ? 'other' : value}
        options={FONTS}
        onChange={(v) => {
          setOther(v === 'other')
          if (v !== 'other') onChange(v)
        }}
      />
      {other && (
        <TextSetting
          label="Font name"
          note="As it appears in other apps, such as “Noto Serif”"
          value={known ? '' : value}
          onChange={(v) => v && onChange(v)}
        />
      )}
    </>
  )
}

export function Range({
  label,
  value,
  min,
  max,
  step = 1,
  unit = '',
  onChange,
}: {
  label: string
  value: number
  min: number
  max: number
  step?: number
  unit?: string
  onChange: (v: number) => void
}) {
  return (
    <label className="setting">
      <span>
        {label}
        <small>
          {value}
          {unit}
        </small>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-valuetext={`${value}${unit}`}
        onChange={(e) => onChange(+e.target.value)}
      />
    </label>
  )
}

function Writing({ settings: s, change }: Props) {
  return (
    <>
      <FontSetting value={s.font} onChange={(font) => change({ font })} />
      <Range
        label="Text size"
        value={s.fontSize}
        min={13}
        max={28}
        unit="px"
        onChange={(fontSize) => change({ fontSize })}
      />
      <Range
        label="Line spacing"
        value={s.lineHeight}
        min={1.3}
        max={2.2}
        step={0.02}
        onChange={(lineHeight) => change({ lineHeight })}
      />
      <Range
        label="Line width"
        value={s.lineWidth}
        min={480}
        max={1200}
        step={20}
        unit="px"
        onChange={(lineWidth) => change({ lineWidth })}
      />
      <Check
        label="Check spelling"
        note="Downloads a dictionary from Google the first time. Your writing isn’t sent anywhere."
        value={s.spellcheck}
        onChange={(spellcheck) => change({ spellcheck })}
      />
    </>
  )
}

const example = (dailyFormat: string) => dailyPath({ dailyFolder: '', dailyFormat }, new Date()).slice(0, -3)

function FormatSetting({ value, onChange }: { value: string; onChange: (v: string) => Promise<void> }) {
  const known = DAILY_FORMATS.includes(value)
  const [custom, setCustom] = useState(!known)
  const [error, setError] = useState('')
  useEffect(() => setCustom(!known), [value])
  return (
    <>
      <Select
        label="Date format"
        value={custom ? 'custom' : value}
        options={[...DAILY_FORMATS.map((f): [string, string] => [f, `${example(f)}   (${f})`]), ['custom', 'Custom…']]}
        onChange={(v) => {
          setError('')
          setCustom(v === 'custom')
          if (v !== 'custom') void onChange(v).then(() => setCustom(false))
        }}
      />
      {custom && (
        <TextSetting
          label="Custom format"
          value={value}
          note={`Now: ${example(value)}. Use YYYY, MM or MMMM, DD or D, and dddd for the weekday. Put words in [brackets]; / makes folders.`}
          onChange={(v) => {
            try {
              parseFormat(v)
              setError('')
              void onChange(v)
            } catch (e) {
              setError((e as Error).message)
            }
          }}
        />
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </>
  )
}

function Daily({ settings: s, change, onDailyFormat }: Props) {
  return (
    <>
      <TextSetting
        label="Folder"
        value={s.dailyFolder}
        placeholder="Top of the vault"
        onChange={(dailyFolder) => change({ dailyFolder: dailyFolder.replace(/^\/+|\/+$/g, '') })}
      />
      <FormatSetting value={s.dailyFormat} onChange={onDailyFormat} />
      <TextSetting
        label="Template"
        note="A note to start each day from. {{date}} and {{time}} are filled in."
        value={s.dailyTemplate}
        placeholder="None"
        onChange={(dailyTemplate) => change({ dailyTemplate })}
      />
      <Check
        label="Open today’s note after unlocking"
        note="Otherwise Graphite returns to where you left off."
        value={s.openDailyOnUnlock}
        onChange={(openDailyOnUnlock) => change({ openDailyOnUnlock })}
      />
      <Check
        label="Show “On this day”"
        note="Under each daily note, what you wrote on the same date in earlier years."
        value={s.onThisDay}
        onChange={(onThisDay) => change({ onThisDay })}
      />
      <Select
        label="Week starts on"
        value={s.weekStart}
        options={[
          [0, 'Sunday'],
          [1, 'Monday'],
        ]}
        onChange={(weekStart) => change({ weekStart })}
      />
    </>
  )
}

function Sync({ sync }: Props) {
  const [cfg, setCfg] = useState<S3Config>(emptyS3)
  const [enabled, setEnabled] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [devices, setDevices] = useState<DeviceInfo[]>([])
  useEffect(() => {
    void api.getSync().then((c) => {
      if (c) setCfg(c)
      setEnabled(c?.enabled ?? false)
    })
  }, [])
  useEffect(() => void api.devices().then(setDevices), [sync.lastSync, sync.state])
  const run = async (fn: () => Promise<unknown>, then: () => void) => {
    setBusy(true)
    setError('')
    try {
      await fn()
      then()
    } catch (e) {
      setError((e as Error).message)
    }
    setBusy(false)
  }
  if (enabled === null) return null
  return (
    <>
      <p>
        Graphite can keep this vault in step with your other devices through any S3-compatible storage. Everything is
        encrypted before it leaves this computer.
      </p>
      {enabled ? (
        <>
          <dl className="facts">
            <dt>Bucket</dt>
            <dd>{[cfg.bucket, cfg.prefix].filter(Boolean).join('/')}</dd>
            <dt>Server</dt>
            <dd>{cfg.endpoint || `Amazon S3, ${cfg.region || 'us-east-1'}`}</dd>
            <dt>Status</dt>
            <dd>{describeSync(sync)}</dd>
          </dl>
          {sync.error &&
            (sync.state === 'offline' ? (
              <p>
                {sync.error} Graphite keeps trying, and your changes are saved on this computer until it gets through.
              </p>
            ) : (
              <p className="error">{sync.error}</p>
            ))}
          {devices.length > 0 && (
            <>
              <h3>Devices</h3>
              <ul className="lines">
                {devices.map((d) => (
                  <li key={d.id}>
                    <span>
                      <strong>
                        {d.name}
                        {d.self && ' (this one)'}
                      </strong>
                      <small>Last change {ago(d.updated)}</small>
                    </span>
                    {!d.self && (
                      <button
                        onClick={() =>
                          void ask({
                            title: `Remove ${d.name}?`,
                            body: 'Its notes are already part of this vault and stay. If that device syncs again, it comes back.',
                            confirm: 'Remove device',
                            run: () => api.forgetDevice(d.id),
                          }).then(() => api.devices().then(setDevices))
                        }
                      >
                        Remove
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
          <div className="actions start">
            <button
              className="primary"
              disabled={busy || sync.state === 'syncing'}
              onClick={() =>
                run(
                  () => api.syncNow(),
                  () => {},
                )
              }
            >
              Sync now
            </button>
            <button
              onClick={() =>
                run(
                  () => api.disconnectSync(),
                  () => setEnabled(false),
                )
              }
            >
              Stop syncing on this device
            </button>
          </div>
        </>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void run(
              () => api.connectSync(cfg),
              () => setEnabled(true),
            )
          }}
        >
          <S3Fields value={cfg} onChange={setCfg} />
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <div className="actions start">
            <button className="primary" disabled={busy}>
              {busy ? 'Checking…' : 'Start syncing'}
            </button>
          </div>
        </form>
      )}
    </>
  )
}

export function describeSync(s: SyncStatus): string {
  if (s.state === 'off') return 'Not syncing'
  if (s.state === 'syncing') return s.progress ? `Syncing ${s.progress.done} of ${s.progress.total}` : 'Syncing…'
  if (s.state === 'error') return 'Sync problem'
  if (s.state === 'offline') return 'Can’t connect, retrying'
  if (s.pending) return 'Changes waiting'
  return s.lastSync ? `Synced ${ago(s.lastSync)}` : 'Connecting…'
}

function Backups({ status: b, onRecover }: { status: BackupStatus; onRecover: () => void }) {
  const [error, setError] = useState('')
  const act = (what: () => Promise<void>) => () => {
    setError('')
    what().catch((e) => setError((e as Error).message))
  }
  return (
    <>
      <h3>Backups</h3>
      <p>
        While the vault is unlocked, Graphite copies it to another folder once a day, still encrypted. It keeps the last
        7 days with a backup and one for each of 6 months. To restore the whole vault, choose “Restore a backup” on the
        lock screen.
      </p>
      {b.folder ? (
        <>
          <p className="path">{b.folder}</p>
          <p role="status">
            {b.running
              ? 'Backing up…'
              : b.last
                ? `Backed up ${ago(b.last)}`
                : b.error
                  ? 'No backup yet'
                  : 'Starting soon'}
          </p>
        </>
      ) : (
        <p>Best on another drive, in case this one fails.</p>
      )}
      {(error || (b.error && !b.running)) && (
        <p className="error" role="alert">
          {error || `The last try failed. ${b.error}`}
        </p>
      )}
      <div className="actions start">
        {b.folder && (
          <button disabled={b.running} onClick={act(api.backUpNow)}>
            Back up now
          </button>
        )}
        <button onClick={act(api.chooseBackups)}>{b.folder ? 'Change folder…' : 'Choose a folder…'}</button>
        {b.folder && <button onClick={onRecover}>Browse backups</button>}
        {b.folder && <button onClick={act(api.stopBackups)}>Turn off</button>}
      </div>
    </>
  )
}

function Updates({ settings: s, change, update, version }: Props) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const check = async () => {
    setError('')
    setBusy(true)
    await api.checkForUpdate().catch((e) => setError((e as Error).message))
    setBusy(false)
  }
  return (
    <>
      <h3>Updates</h3>
      <Check
        label="Tell me about new versions"
        note="Asks GitHub once a day while unlocked. It sees your IP address, as any website does, and nothing about you or your notes. Nothing is downloaded."
        value={!!s.updates}
        onChange={(updates) => change({ updates })}
      />
      <div className="setting">
        <span role="status">
          {update?.newer
            ? `Graphite ${update.newer} is out. You have ${version}.`
            : update?.checked
              ? `You have the latest version, ${version}.`
              : `You have Graphite ${version}.`}
          {update?.checked && <small>Checked {ago(update.checked)}</small>}
        </span>
        {update?.newer ? (
          <button onClick={() => void api.showUpdate().catch((e) => setError((e as Error).message))}>
            See what’s new
          </button>
        ) : (
          <button disabled={busy} onClick={() => void check()}>
            {busy ? 'Checking…' : 'Check now'}
          </button>
        )}
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </>
  )
}

function VaultPane(p: Props) {
  const { backup, settings: s, change, onExport, onImport, onUnused, showHidden, setShowHidden, version } = p
  const [stored, setStored] = useState<ReturnType<Api['storedFiles']> | null>(null)
  const [progress, setProgress] = useState('')
  const [pw, setPw] = useState({ old: '', next: '', again: '' })
  const [newKey, setNewKey] = useState(false)
  const [changing, setChanging] = useState(false)
  const [changed, setChanged] = useState<{ text: string; error: boolean } | null>(null)
  const load = () => void api.storedFiles().then(setStored)
  useEffect(load, [backup?.folder])
  useEffect(
    () => on('progress', (x) => setProgress(x ? `${x.label} ${x.done}${x.total ? ` of ${x.total}` : ''}` : '')),
    [],
  )
  const changePassword = async () => {
    setChanged(null)
    if (pw.next.length < MIN_PASSWORD) return setChanged({ text: 'Use at least 8 characters.', error: true })
    if (pw.next !== pw.again) return setChanged({ text: 'The two new passwords don’t match.', error: true })
    setChanging(true)
    try {
      await (newKey ? api.replaceKey : api.changePassword)(pw.old, pw.next)
      setPw({ old: '', next: '', again: '' })
      setNewKey(false)
      setChanged({
        text: newKey
          ? 'Password and key replaced. If you sync, lock your other devices and unlock them with the new password. Until then they keep their changes to themselves.'
          : 'Password changed. Your other devices will ask for the new one after they next sync.',
        error: false,
      })
      load()
    } catch (e) {
      setChanged({ text: (e as Error).message, error: true })
    }
    setChanging(false)
  }
  return (
    <>
      <Select
        label="Lock after no activity for"
        value={s.autoLockMinutes}
        options={[
          [5, '5 minutes'],
          [15, '15 minutes'],
          [30, '30 minutes'],
          [60, '1 hour'],
          [0, 'Never'],
        ]}
        onChange={(autoLockMinutes) => change({ autoLockMinutes })}
      />
      <Check
        label="Lock when the computer sleeps"
        value={s.lockOnSuspend}
        onChange={(lockOnSuspend) => change({ lockOnSuspend })}
      />
      <TextSetting
        label="Folder for pasted pictures"
        value={s.attachmentsFolder}
        placeholder="Top of the vault"
        onChange={(v) => change({ attachmentsFolder: v.replace(/^\/+|\/+$/g, '') })}
      />
      <div className="setting">
        <span>
          Unused media
          <small>Pictures, recordings, videos and PDFs that no note uses.</small>
        </span>
        <button onClick={onUnused}>Review…</button>
      </div>

      {backup && <Backups status={backup} onRecover={p.onRecover} />}

      <h3>Import and export</h3>
      <div className="setting">
        <span>
          Import notes
          <small>
            From a folder of markdown or an Obsidian vault, keeping its subfolders. The originals aren’t changed.
          </small>
        </span>
        <button disabled={!!progress} onClick={onImport}>
          Import…
        </button>
      </div>
      <div className="setting">
        <span>
          Export or back up
          <small>Markdown, web pages, PDF, Word, JSON, or an encrypted archive that opens without Graphite.</small>
        </span>
        <button disabled={!!progress} onClick={onExport}>
          Export…
        </button>
      </div>
      {progress && <p role="status">{progress}</p>}

      <h3>Change password</h3>
      <Check
        label="Also replace the encryption key"
        note="For a lost computer or a leaked password. Without this, an old copy of the vault and its old password can still unlock what you write from now on."
        value={newKey}
        onChange={setNewKey}
      />
      {newKey && (
        <p>
          What’s already written keeps its old key, so whoever has that can still read it. They can also read the S3
          keys stored in the vault. If you sync, make new S3 keys with your storage provider afterwards, enter them
          under Sync, and delete the old ones there once your other devices have synced.
        </p>
      )}
      <form
        className="password"
        onSubmit={(e) => {
          e.preventDefault()
          void changePassword()
        }}
      >
        {(
          [
            ['old', 'Current'],
            ['next', 'New'],
            ['again', 'New again'],
          ] as const
        ).map(([k, label]) => (
          <label className="field" key={k}>
            <span>{label}</span>
            <input
              type="password"
              autoComplete="off"
              required
              value={pw[k]}
              onChange={(e) => setPw({ ...pw, [k]: e.target.value })}
            />
          </label>
        ))}
        <WeakPassword password={pw.next} />
        <button disabled={changing}>
          {changing ? 'Changing…' : newKey ? 'Change password and key' : 'Change password'}
        </button>
      </form>
      {changed && (
        <p className={changed.error ? 'error' : undefined} role={changed.error ? 'alert' : 'status'}>
          {changed.text}
        </p>
      )}

      <Updates {...p} />

      <h3>Everything Graphite {version} stores</h3>
      <Check
        label="Show preference files in the file list"
        note="Settings, window state and sync details are files in the vault too, under .graphite"
        value={showHidden}
        onChange={setShowHidden}
      />
      {stored && (
        <>
          <p className="path">{stored.root}</p>
          <div className="stored" tabIndex={0}>
            <table>
              <thead>
                <tr>
                  <th>File on disk and in S3</th>
                  <th>What it holds</th>
                  <th>Size</th>
                </tr>
              </thead>
              <tbody>
                {stored.files.map((f) => (
                  <tr key={f.path}>
                    <td title={f.path}>{f.path.length > 26 ? `${f.path.slice(0, 22)}…` : f.path}</td>
                    <td>{f.what}</td>
                    <td>{bytes(f.size)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p>
            {stored.files.length} files, {bytes(stored.files.reduce((n, f) => n + f.size, 0))}. Outside the vault,
            Graphite keeps only:
          </p>
          <ul className="lines">
            {stored.outside.map((o) => (
              <li key={o.path}>
                <span>
                  <strong>{o.path}</strong>
                  <small>{o.what}</small>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  )
}
