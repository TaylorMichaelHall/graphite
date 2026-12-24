import { Annotation, ChangeSet, Text } from '@codemirror/state'
import type { EditorView, ViewUpdate } from '@codemirror/view'
import { diffIndices } from 'node-diff3'
import { api } from '../api.ts'

/** Marks changes that came from disk or another device, not the keyboard. */
export const External = Annotation.define<boolean>()

/** Line-level changes from one text to another, so the cursor stays put. */
export function diffChanges(from: string, to: string): ChangeSet {
  const a = from.split('\n')
  const b = to.split('\n')
  const start = [0]
  for (const l of a) start.push(start.at(-1)! + l.length + 1)
  const len = from.length
  const specs = diffIndices(a, b).map((d) => {
    const [i, n] = d.buffer1
    const lines = d.buffer2Content
    let f = start[i]!
    let t = start[i + n]!
    let insert = lines.map((l) => l + '\n').join('')
    // The last line has no newline after it; borrow the one before instead.
    if (t > len) {
      t = len
      if (n === 0 || lines.length === 0) {
        f = Math.max(0, f - 1)
        insert = lines.length ? '\n' + lines.join('\n') : ''
      } else insert = lines.join('\n')
    }
    return { from: Math.min(f, len), to: t, insert }
  })
  return ChangeSet.of(specs, len)
}

export interface BufferEvents {
  onGone(): void
  onError(message: string | null): void
}

/** Keeps one open note and the vault in step, whichever side changes. */
export class NoteBuffer {
  private timer: ReturnType<typeof setTimeout> | null = null
  private dirtySince = 0
  private working: Promise<void> | null = null
  private inFlight: ChangeSet | null = null
  private recheck = false
  private closed = false

  constructor(
    private view: EditorView,
    public path: string,
    private base: string | null,
    private saved: string,
    private events: BufferEvents,
  ) {}

  get dirty() {
    return this.view.state.doc.toString() !== this.saved
  }

  onUpdate(u: ViewUpdate) {
    if (!u.docChanged) return
    if (this.inFlight) this.inFlight = this.inFlight.compose(u.changes)
    if (u.transactions.every((t) => !t.docChanged || t.annotation(External))) return
    const now = Date.now()
    this.dirtySince ||= now
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.save(), Math.max(0, Math.min(900, this.dirtySince + 5000 - now)))
  }

  /** Writes unsaved text. Resolves once it's encrypted and on disk. */
  async save(): Promise<void> {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    while (this.working) await this.working.catch(() => {})
    if (!this.dirty) return
    this.working = this.write()
    try {
      await this.working
    } finally {
      this.working = null
    }
    if (this.recheck && !this.closed) {
      this.recheck = false
      await this.refresh()
    }
  }

  /** Renames the note without closing it. Saves wait until the new name is in place. */
  async move(to: string, rename: () => Promise<void>) {
    await this.save()
    while (this.working) await this.working
    this.working = rename().then(() => void (this.path = to))
    try {
      await this.working
    } finally {
      this.working = null
      this.recheck = false
      void this.refresh()
    }
  }

  private async write() {
    const text = this.view.state.doc.toString()
    this.dirtySince = 0
    this.inFlight = ChangeSet.empty(this.view.state.doc.length)
    try {
      const r = await api.saveText(this.path, text, this.base)
      this.base = r.blob
      this.saved = r.text
      if (r.text !== text && !this.closed) {
        const changes = diffChanges(text, r.text).map(this.inFlight)
        this.inFlight = null
        this.view.dispatch({ changes, annotations: External.of(true) })
      }
      this.events.onError(null)
    } catch (e) {
      this.events.onError((e as Error).message)
      // Even after the note is closed, keep trying: this text exists nowhere else.
      this.timer = setTimeout(() => void this.save(), 5000)
    } finally {
      this.inFlight = null
    }
  }

  /** Picks up a change made elsewhere, merging it with anything unsaved here. */
  async refresh(): Promise<void> {
    if (this.working) {
      this.recheck = true
      return
    }
    const head = await api.readText(this.path).catch(() => null)
    if (this.closed || this.working) return
    if (this.dirty) return this.save()
    if (!head) {
      if (this.base !== null) this.events.onGone()
      return
    }
    if (head.blob === this.base) return
    const changes = diffChanges(this.saved, head.text)
    this.base = head.blob
    this.saved = head.text
    this.view.dispatch({ changes, annotations: External.of(true) })
  }

  async close() {
    this.closed = true
    await this.save()
  }
}

export const toText = (s: string) => Text.of(s.split('\n'))
