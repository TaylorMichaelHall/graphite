import { useEffect, useState } from 'react'
import { checkName, isMarkdown } from '../shared/paths.ts'
import type { FileInfo } from '../shared/types.ts'
import { expandTemplate, type TaskGroup } from '../shared/writing.ts'
import { api } from './api.ts'
import { Modal, mod, wantsTab } from './ui.tsx'

export function WritingDialog({
  capture,
  list,
  save,
  onCapture,
  onCreated,
  onClose,
}: {
  capture: boolean
  list: FileInfo[]
  save: () => Promise<void>
  onCapture: (text: string) => Promise<void>
  onCreated: (path: string) => void
  onClose: () => void
}) {
  const templates = list
    .map((f) => f.path)
    .filter((p) => p.startsWith('Templates/') && isMarkdown(p))
    .sort()
  const [source, setSource] = useState(templates[0] ?? '')
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const heading = capture ? 'Quick capture' : source ? 'New note from template' : 'New template'
  const submit = async () => {
    if (busy || !value.trim()) return
    setBusy(true)
    try {
      await save()
      if (capture) {
        await onCapture(value.trim())
        onClose()
      } else {
        const name = checkName(value.trim().replace(/\.md$/i, '')) + '.md'
        const path = source ? name : 'Templates/' + name
        const text = source ? expandTemplate((await api.readText(source)).text, path, new Date()) : ''
        await api.createNote(path, text)
        onCreated(path)
      }
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }
  return (
    <Modal label={heading} className="small writing" onClose={() => !busy && onClose()}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <h2>{heading}</h2>
        {capture ? (
          <textarea
            aria-label="Thought"
            rows={5}
            placeholder="Add a timestamped thought to today’s note…"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault()
                void submit()
              }
            }}
          />
        ) : (
          <>
            <select aria-label="Template" value={source} onChange={(e) => setSource(e.target.value)}>
              {templates.map((p) => (
                <option key={p} value={p}>
                  {p.slice(10, -3)}
                </option>
              ))}
              <option value="">Create a template…</option>
            </select>
            <input
              aria-label="Name"
              placeholder={source ? 'Note name or folder/name' : 'Template name'}
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
            <p>Templates are notes in Templates/. Use {'{{title}}, {{date}} and {{time}}'} to fill in each new note.</p>
          </>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="actions">
          <button type="button" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={busy || !value.trim()}>
            {capture ? 'Capture ' + mod + 'Enter' : 'Create'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

export function Tasks({
  onOpen,
  onClose,
}: {
  onOpen: (path: string, offset: number, tab: boolean) => void
  onClose: () => void
}) {
  const [groups, setGroups] = useState<TaskGroup[] | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    void api.tasks().then(setGroups, (e) => setError(e.message))
  }, [])
  const complete = async (g: TaskGroup, offset: number) => {
    setBusy(true)
    setError('')
    try {
      await api.completeTask(g.path, g.blob, offset)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      await api.tasks().then(setGroups, (e) => setError(e.message))
      setBusy(false)
    }
  }
  return (
    <Modal label="Open tasks" className="wide timeline tasks" onClose={onClose}>
      <header>
        <h2>Open tasks</h2>
        <button onClick={onClose}>Close</button>
      </header>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="feed">
        {!groups && !error && <p>Loading…</p>}
        {groups?.length === 0 && <p>No open tasks. Write “- [ ]” followed by a task in any note.</p>}
        {groups?.map((g) => (
          <article key={g.path}>
            <strong>{g.path}</strong>
            {g.tasks.map((t) => (
              <div key={t.offset}>
                <input
                  type="checkbox"
                  aria-label={'Complete ' + t.label}
                  checked={false}
                  disabled={busy}
                  onChange={() => void complete(g, t.offset)}
                />
                <button onClick={(e) => onOpen(g.path, t.offset, wantsTab(e))}>{t.label || 'Untitled task'}</button>
              </div>
            ))}
          </article>
        ))}
      </div>
    </Modal>
  )
}
