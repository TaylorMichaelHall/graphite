import { EditorSelection, EditorState } from '@codemirror/state'
import type { ViewUpdate } from '@codemirror/view'
import { EditorView } from '@codemirror/view'
import { useEffect, useRef, useState } from 'react'
import { dateOfDaily } from '../shared/daily.ts'
import { findPart } from '../shared/parts.ts'
import { basename, dirname, isImage, isMarkdown, join, titleOf } from '../shared/paths.ts'
import type { Backlink, Settings } from '../shared/types.ts'
import { api, on } from './api.ts'
import { NoteBuffer } from './editor/buffer.ts'
import { refreshEmbeds } from './editor/embed.ts'
import { foldAll, foldKeys, restoreFolds, unfoldAll } from './editor/fold.ts'
import type { PreviewHost } from './editor/preview.ts'
import { refreshPreview } from './editor/preview.ts'
import { editorSetup } from './editor/setup.ts'
import type { Files } from './files.ts'
import { files } from './files.ts'
import { OnThisDay } from './OnThisDay.tsx'
import { Outline } from './Outline.tsx'
import { wantsTab } from './ui.tsx'

export interface Target {
  /** Stays the same while a note is open, even if it's renamed. */
  id?: number
  path: string
  /** Where to put the cursor. */
  offset?: number
  heading?: string
  scroll?: number
  /** Select the title, for a note just created. */
  naming?: boolean
}

export interface NoteHandle {
  move(to: string, rename: () => Promise<void>): Promise<void>
  save(): Promise<void>
  position(): { cursor: number; scroll: number }
  folds(): number[]
  fold(all: boolean): void
  focus(): void
}

interface Props {
  target: Target
  /** Whether its tab is the one showing. */
  active: boolean
  settings: Settings
  index: Files
  /** What was folded when this note was last open. */
  folds: number[]
  outline: boolean
  handle: React.RefObject<NoteHandle | null>
  onOpen(t: Target, tab: boolean): void
  onLink(target: string, heading: string, tab?: boolean): void
  onTag(tag: string): void
  onRename(path: string, to: string): Promise<void>
  onGone(path: string): void
  onDay(step: number): void
  onOutline(): void
  onError(message: string | null): void
}

const MIME: Record<string, string> = { svg: 'image/svg+xml', jpg: 'image/jpeg' }

/** Pictures decrypted for the open note. They exist only as in-memory blobs. */
export class Pictures {
  private urls = new Map<string, Promise<string | null>>()
  get(path: string): Promise<string | null> {
    const blob = files.current.list.find((f) => f.path === path)?.blob
    if (!blob) return Promise.resolve(null)
    let url = this.urls.get(blob)
    if (!url) {
      const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase()
      url = api.readBytes(path).then(
        (b) => URL.createObjectURL(new Blob([b as BlobPart], { type: MIME[ext] ?? `image/${ext}` })),
        () => null,
      )
      this.urls.set(blob, url)
    }
    return url
  }
  clear() {
    for (const u of this.urls.values()) void u.then((x) => x && URL.revokeObjectURL(x))
    this.urls.clear()
  }
}

/** Text of notes embedded in the open one, by blob. */
class Texts {
  private known = new Map<string, string | Promise<string>>()
  note(path: string) {
    const version = files.current.list.find((f) => f.path === path)?.blob
    if (!version) return null
    return { version, text: () => this.known.get(version) ?? this.load(path, version) }
  }
  private load(path: string, version: string) {
    const text = api.readText(path).then((r) => {
      // Kept as plain text from now on, so it can be drawn again at once.
      if (this.known.size > 100) this.known.clear()
      this.known.set(r.blob, r.text)
      return r.text
    })
    text.catch(() => this.known.delete(version))
    this.known.set(version, text)
    return text
  }
}

async function startingText(path: string, day: Date | null, settings: Settings): Promise<string> {
  if (!day || !settings.dailyTemplate) return ''
  const t = files.current.resolver.resolve(settings.dailyTemplate)
  if (!t) return ''
  const { text } = await api.readText(t)
  const now = new Date()
  return text
    .replace(/\{\{date(?::[^}]*)?\}\}/g, titleOf(path))
    .replace(/\{\{title\}\}/g, titleOf(path))
    .replace(/\{\{time(?::[^}]*)?\}\}/g, now.toTimeString().slice(0, 5))
}

const headingOffset = (doc: string, heading: string) => findPart(doc, heading)?.from ?? null

export function NoteView(p: Props) {
  const { path } = p.target
  if (!isMarkdown(path) && !path.endsWith('.json'))
    return (
      <div className="page" hidden={!p.active}>
        <Attachment path={path} key={path} onGone={p.onGone} />
      </div>
    )
  return <Note {...p} key={`${p.target.id}${p.settings.spellcheck}`} />
}

function Note(p: Props) {
  const { target, active, settings, index } = p
  const { path } = target
  const day = dateOfDaily(settings, path)
  const host = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const [shown, setShown] = useState<EditorView | null>(null)
  const watchers = useRef(new Set<(u: ViewUpdate) => void>())
  const [links, setLinks] = useState<Backlink[]>([])
  const props = useRef(p)
  props.current = p

  useEffect(() => {
    let dead = false
    let close = () => {}
    void (async () => {
      let base: string | null = null
      let text = ''
      try {
        const r = await api.readText(path)
        base = r.blob
        text = r.text
      } catch {
        // A daily note isn't created until something is written in it.
        if (!day) return dead ? undefined : p.onGone(path)
        text = await startingText(path, day, settings).catch(() => '')
      }
      if (dead || !host.current) return

      const pictures = new Pictures()
      const texts = new Texts()
      const preview: PreviewHost = {
        path: () => props.current.target.path,
        trail: [],
        note: (x) => texts.note(x),
        resolve: (t) => files.current.resolver.resolve(t),
        image: (x) => (isImage(x) ? pictures.get(x) : Promise.resolve(null)),
        openLink: (t, h, tab) => props.current.onLink(t, h, tab),
        openTag: (t) => props.current.onTag(t),
        openUrl: (u) => {
          if (/^(https?|mailto):/i.test(u)) void api.openExternal(u).catch((e) => props.current.onError(e.message))
          else {
            const [file, h] = u.split('#')
            let name = file!
            try {
              name = decodeURIComponent(name)
            } catch {
              /* not encoded */
            }
            props.current.onLink(name.replace(/^\.\//, ''), h ?? '')
          }
        },
      }
      let buffer: NoteBuffer
      const headed = target.heading ? headingOffset(text, target.heading) : null
      const at = Math.min(headed ?? target.offset ?? (day && base === null ? text.length : 0), text.length)
      const v = new EditorView({
        parent: host.current,
        state: EditorState.create({
          doc: text,
          selection: EditorSelection.cursor(at),
          extensions: [
            editorSetup({
              host: preview,
              hint: day ? 'What happened today?' : 'Start writing',
              spellcheck: settings.spellcheck,
              onError: (m) => props.current.onError(m),
            }),
            EditorView.updateListener.of((u) => {
              buffer?.onUpdate(u)
              for (const w of watchers.current) w(u)
            }),
          ],
        }),
      })
      buffer = new NoteBuffer(v, path, base, v.state.doc.toString(), {
        onGone: () => props.current.onGone(buffer.path),
        onError: (m) => props.current.onError(m && `This note couldn’t be saved: ${m} Trying again.`),
      })
      restoreFolds(v, props.current.folds)
      view.current = v
      setShown(v)
      if ((target.offset !== undefined && target.scroll === undefined) || headed !== null)
        v.dispatch({ effects: EditorView.scrollIntoView(at, { y: headed !== null ? 'start' : 'center', yMargin: 40 }) })
      if (target.scroll) requestAnimationFrame(() => scroller.current && (scroller.current.scrollTop = target.scroll!))
      if (!target.naming) v.focus()
      p.handle.current = {
        save: () => buffer.save(),
        move: (to, rename) => buffer.move(to, rename),
        position: () => ({ cursor: v.state.selection.main.head, scroll: scroller.current?.scrollTop ?? 0 }),
        folds: () => foldKeys(v.state),
        fold: (all) => (all ? foldAll : unfoldAll)(v),
        focus: () => v.focus(),
      }
      const off = on('files', (changed) => {
        if (changed.includes(buffer.path)) void buffer.refresh()
      })
      close = () => {
        off()
        void buffer.close()
        v.destroy()
        pictures.clear()
        view.current = null
      }
    })()
    return () => {
      dead = true
      p.handle.current = null
      close()
    }
  }, [target.id])

  // Coming back to its tab.
  useEffect(() => {
    if (active && !target.naming && !document.querySelector('dialog[open]')) view.current?.focus()
  }, [active])

  // The same note, asked for at another place: jump there without reopening it.
  useEffect(() => {
    const v = view.current
    if (!v) return
    const at = target.heading ? headingOffset(v.state.doc.toString(), target.heading) : target.offset
    if (at === undefined || at === null) return
    const pos = Math.min(at, v.state.doc.length)
    v.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: 'center' }) })
    v.focus()
  }, [target])

  useEffect(() => {
    if (!active) return
    view.current?.dispatch({ effects: refreshPreview.of(null) })
    refreshEmbeds()
    let live = true
    void api.backlinks(path).then(
      (l) => live && setLinks(l),
      () => {},
    )
    return () => void (live = false)
  }, [path, index, active])

  return (
    <div className="page" hidden={!active}>
      <div className="note" ref={scroller}>
        <article
          onMouseDown={(e) => {
            // Clicking the empty space around the text puts the cursor in it.
            if (e.target !== e.currentTarget || !view.current) return
            e.preventDefault()
            view.current.dispatch({ selection: { anchor: view.current.state.doc.length } })
            view.current.focus()
          }}
        >
          {day ? (
            <DayTitle day={day} onDay={p.onDay} />
          ) : (
            <Title
              key={path}
              path={path}
              naming={!!target.naming}
              onRename={p.onRename}
              onDone={() => view.current?.focus()}
            />
          )}
          <div ref={host} className="editor" />
          {day && active && settings.onThisDay && (
            <OnThisDay day={day} settings={settings} index={index} onOpen={(to, tab) => p.onOpen({ path: to }, tab)} />
          )}
          {links.length > 0 && (
            <section className="backlinks">
              <h2>Linked from</h2>
              <ul>
                {links.map((l, i) => (
                  <li key={i}>
                    <button
                      onClick={(e) => p.onOpen({ path: l.path, offset: l.offset }, wantsTab(e))}
                      onAuxClick={(e) => e.button === 1 && p.onOpen({ path: l.path, offset: l.offset }, true)}
                    >
                      <strong>{titleOf(l.path)}</strong>
                      <span>{l.text.replace(/!?\[\[([^\]|]*\|)?([^\]]*)\]\]/g, '$2')}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </article>
      </div>
      {p.outline && <Outline view={shown} scroller={scroller} watchers={watchers.current} onClose={p.onOutline} />}
    </div>
  )
}

function DayTitle({ day, onDay }: { day: Date; onDay: (n: number) => void }) {
  return (
    <header className="day-title">
      <h1>
        {day.toLocaleDateString([], { weekday: 'long' })}
        <span>{day.toLocaleDateString([], { day: 'numeric', month: 'long', year: 'numeric' })}</span>
      </h1>
      <div>
        <button onClick={() => onDay(-1)}>Day before</button>
        <button onClick={() => onDay(1)}>Day after</button>
      </div>
    </header>
  )
}

function Title({
  path,
  naming,
  onRename,
  onDone,
}: {
  path: string
  naming: boolean
  onRename: Props['onRename']
  onDone: () => void
}) {
  const [value, setValue] = useState(titleOf(path))
  const [error, setError] = useState('')
  const ref = useRef<HTMLTextAreaElement>(null)
  const busy = useRef(false)
  useEffect(() => {
    if (naming) ref.current?.select()
  }, [])
  const resize = () => {
    const el = ref.current!
    el.style.height = '0'
    el.style.height = `${el.scrollHeight}px`
  }
  useEffect(resize, [value])
  useEffect(() => {
    const o = new ResizeObserver(() => ref.current && resize())
    o.observe(ref.current!.parentElement!)
    return () => o.disconnect()
  }, [])
  const commit = async () => {
    const name = value.trim()
    if (busy.current) return
    if (name === titleOf(path)) return setError('')
    if (!name) return setValue(titleOf(path))
    if (name.includes('/'))
      return setError('Titles can’t contain “/”. To move a note, right-click it in the file list.')
    busy.current = true
    try {
      const ext = path.match(/\.\w+$/)?.[0] ?? '.md'
      await onRename(path, join(dirname(path), name + ext))
      setError('')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      busy.current = false
    }
  }
  return (
    <header className="title">
      <textarea
        ref={ref}
        rows={1}
        value={value}
        aria-label="Title"
        spellCheck={false}
        onChange={(e) => setValue(e.target.value.replace(/\n/g, ' '))}
        onBlur={() => void commit()}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || (e.key === 'ArrowDown' && ref.current!.selectionStart === value.length)) {
            e.preventDefault()
            // Move on at once, so nothing typed next is lost while the rename runs.
            void commit()
            onDone()
          } else if (e.key === 'Escape') setValue(titleOf(path))
        }}
      />
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </header>
  )
}

function Attachment({ path, onGone }: { path: string; onGone: (p: string) => void }) {
  const [url, setUrl] = useState<string | null>(null)
  const [saved, setSaved] = useState('')
  useEffect(() => {
    const pictures = new Pictures()
    if (isImage(path)) void pictures.get(path).then((u) => (u ? setUrl(u) : onGone(path)))
    return () => pictures.clear()
  }, [path])
  return (
    <div className="note attachment">
      <article>
        <h1>{basename(path)}</h1>
        {url && <img src={url} alt="" />}
        {!isImage(path) && (
          <p>
            Graphite can’t display this kind of file. Save a copy to open it in another app. The copy won’t be
            encrypted.
          </p>
        )}
        <button
          onClick={() =>
            void api.saveCopy(path).then(
              (p) => p && setSaved(`Saved to ${p}`),
              (e) => setSaved(e.message),
            )
          }
        >
          Save a copy…
        </button>
        {saved && <p>{saved}</p>}
      </article>
    </div>
  )
}
