import type { ReactNode } from 'react'
import { useEffect, useRef, useState } from 'react'

const PATHS = {
  statistics: 'M2 14h12M3 11V8m5 3V2m5 9V5',
  commands: 'M6 6H4a2 2 0 1 1 2-2v8a2 2 0 1 1-2-2h8a2 2 0 1 1-2 2V4a2 2 0 1 1 2 2H6',
  star: 'M8 1.5l2 4.2 4.5.6-3.3 3.2.8 4.5-4-2.1L4 14l.8-4.5-3.3-3.2L6 5.7z',
  pin: 'M6 2h7l-1 2v4l2 2H5l2-2V4zM9.5 10v4.5',
  lock: 'M4.5 7V5a3.5 3.5 0 0 1 7 0v2M3.5 7h9v6.5h-9z',
  search: 'M7 11.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9ZM10.5 10.5 14 14',
  note: 'M9 2.5H3.5v11h9V6M9 2.5 12.5 6M9 2.5V6h3.5M8 8v3.5M6.25 9.75h3.5',
  folder: 'M1.5 3.5h4.5l1.5 2h7v7.5h-13zM8 7.5v3.5M6.25 9.25h3.5',
  left: 'M10 3 5 8l5 5',
  right: 'M6 3l5 5-5 5',
  down: 'M3.5 6 8 10.5 12.5 6',
  more: 'M3.5 8h.01M8 8h.01M12.5 8h.01',
  sidebar: 'M2 3h12v10H2zM6 3v10',
  gear: 'M2 4.5h7M12 4.5h2M2 11.5h2M7 11.5h7M10.5 6.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM5.5 13.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z',
  close: 'M3.5 3.5l9 9M12.5 3.5l-9 9',
  picture: 'M2 3h12v10H2zM2 11l3.5-3.5L9 11l2-2 3 2.5M10.5 6h.01',
  sort: 'M5 3v10M2.5 10.5 5 13l2.5-2.5M9 4h5M9 8h4M9 12h2.5',
  collapse: 'M4.5 2.5 8 6l3.5-3.5M4.5 13.5 8 10l3.5 3.5',
  outline: 'M2.500 4h11M5.500 8h8M5.500 12h8',
  plus: 'M8 3v10M3 8h10',
  tag: 'M6.2 2.5 4.8 13.5M11.2 2.5 9.800 13.500M2.800 5.800h11M2.200 10.200h11',
  trash: 'M2.5 4.5h11M6 4.5v-2h4v2M4 4.5l.6 9h6.8l.6-9M6.8 7v4M9.2 7v4',
  file: 'M9 2.5H3.5v11h9V6M9 2.5 12.5 6M9 2.5V6h3.5',
} as const

export function Icon({ name }: { name: keyof typeof PATHS }) {
  return (
    <svg className="icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
      <path
        d={PATHS[name]}
        fill="none"
        stroke="currentColor"
        strokeWidth={name === 'more' ? 2.2 : 1.3}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function IconButton({
  icon,
  label,
  onClick,
  disabled,
  pressed,
}: {
  icon: keyof typeof PATHS
  label: string
  onClick: (e: React.MouseEvent) => void
  disabled?: boolean
  pressed?: boolean
}) {
  return (
    <button
      type="button"
      className="icon-button"
      title={label}
      aria-label={label.replace(/ \(.*\)$/, '')}
      onClick={onClick}
      disabled={disabled}
      aria-pressed={pressed}
    >
      <Icon name={icon} />
    </button>
  )
}

export function Modal({
  children,
  onClose,
  className = '',
  label,
}: {
  children: ReactNode
  onClose: () => void
  className?: string
  label: string
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    ref.current?.showModal()
    return () => before?.focus?.()
  }, [])
  return (
    <dialog
      ref={ref}
      className={`modal ${className}`}
      aria-label={label}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onMouseDown={(e) => e.target === ref.current && onClose()}
    >
      <div className="modal-body">{children}</div>
    </dialog>
  )
}

interface Question {
  title: string
  body?: string
  /** Present when asking for text. */
  value?: string
  label?: string
  confirm: string
  danger?: boolean
  /** Runs before closing; an error keeps the dialog open and is shown in it. */
  run?: (value: string) => Promise<unknown> | unknown
}

let askNow: ((q: Question) => Promise<string | null>) | null = null
/** Shows a small dialog. Resolves to the entered text ('' if none was asked for), or null if cancelled. */
export const ask = (q: Question) => askNow?.(q) ?? Promise.resolve(null)

export function Dialogs() {
  const [q, setQ] = useState<(Question & { done: (v: string | null) => void }) | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    askNow = (x) =>
      new Promise((done) => {
        setError('')
        setQ({ ...x, done })
      })
    return () => void (askNow = null)
  }, [])
  useEffect(() => {
    const el = input.current
    if (!el) return
    el.focus()
    const start = el.value.lastIndexOf('/') + 1
    const dot = el.value.endsWith('.md') ? el.value.length - 3 : el.value.length
    el.setSelectionRange(start, dot)
  }, [q])
  if (!q) return null
  const finish = (v: string | null) => {
    setQ(null)
    q.done(v)
  }
  return (
    <Modal onClose={() => finish(null)} className="small" label={q.title}>
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          const v = input.current?.value ?? ''
          setBusy(true)
          try {
            await q.run?.(v)
            finish(v)
          } catch (err) {
            setError((err as Error).message)
          } finally {
            setBusy(false)
          }
        }}
      >
        <h2>{q.title}</h2>
        {q.body && <p>{q.body}</p>}
        {q.value !== undefined && (
          <input ref={input} aria-label={q.label ?? q.title} defaultValue={q.value} spellCheck={false} />
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="actions">
          <button type="button" onClick={() => finish(null)}>
            Cancel
          </button>
          <button className={q.danger ? 'danger' : 'primary'} disabled={busy} autoFocus={q.value === undefined}>
            {q.confirm}
          </button>
        </div>
      </form>
    </Modal>
  )
}

export interface MenuItem {
  label: string
  run: () => void
  danger?: boolean
  /** Shows a tick, for choices. */
  checked?: boolean
}

export function ContextMenu({
  at,
  items,
  onClose,
}: {
  at: { x: number; y: number }
  items: MenuItem[]
  onClose: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = ref.current!
    const r = el.getBoundingClientRect()
    el.style.left = `${Math.max(4, Math.min(at.x, innerWidth - r.width - 6))}px`
    el.style.top = `${Math.max(4, Math.min(at.y, innerHeight - r.height - 6))}px`
    el.querySelector('button')?.focus()
    const away = (e: Event) => !el.contains(e.target as Node) && onClose()
    window.addEventListener('mousedown', away)
    window.addEventListener('blur', onClose)
    return () => {
      window.removeEventListener('mousedown', away)
      window.removeEventListener('blur', onClose)
    }
  }, [at])
  return (
    <div
      ref={ref}
      className="menu"
      role="menu"
      style={{ left: at.x, top: at.y }}
      onKeyDown={(e) => {
        const all = [...ref.current!.querySelectorAll('button')]
        const i = all.indexOf(document.activeElement as HTMLButtonElement)
        if (e.key === 'Escape') onClose()
        else if (e.key === 'ArrowDown') all[(i + 1) % all.length]!.focus()
        else if (e.key === 'ArrowUp') all[(i - 1 + all.length) % all.length]!.focus()
        else return
        e.preventDefault()
        e.stopPropagation()
      }}
    >
      {items.map((it) => (
        <button
          key={it.label}
          {...(it.checked === undefined
            ? { role: 'menuitem' }
            : { role: 'menuitemcheckbox', 'aria-checked': it.checked })}
          className={it.danger ? 'danger-text' : ''}
          onClick={() => {
            onClose()
            it.run()
          }}
        >
          {it.checked !== undefined && <span className="tick">{it.checked ? '✓' : ''}</span>}
          {it.label}
        </button>
      ))}
    </div>
  )
}

export function ago(t: number, now = Date.now()): string {
  const s = Math.round((now - t) / 1000)
  if (s < 45) return 'just now'
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`
  const d = new Date(t)
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  if (d.toDateString() === new Date(now).toDateString()) return `today at ${time}`
  return `${shortDate(t, now)} at ${time}`
}

export function shortDate(t: number, now = Date.now()): string {
  const d = new Date(t)
  const year = d.getFullYear() === new Date(now).getFullYear() ? undefined : 'numeric'
  return d.toLocaleDateString([], { day: 'numeric', month: 'short', year })
}

export const bytes = (n: number) =>
  n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`

/** Whether a click or key press asks for a new tab. */
export const wantsTab = (e: { ctrlKey: boolean; metaKey: boolean; button?: number }) =>
  e.button === 1 || (isMac ? e.metaKey : e.ctrlKey)

export const isMac = navigator.userAgent.includes('Mac')
export const mod = isMac ? '⌘' : 'Ctrl+'
