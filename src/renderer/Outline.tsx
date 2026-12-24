import { syntaxTree } from '@codemirror/language'
import type { ViewUpdate } from '@codemirror/view'
import { EditorView } from '@codemirror/view'
import { useEffect, useRef, useState } from 'react'
import type { Section } from './editor/fold.ts'
import { headings, readOn } from './editor/fold.ts'
import { IconButton } from './ui.tsx'

/** The section being written in, or read if the cursor is out of sight. */
function currentHeading(view: EditorView, scroller: HTMLElement, list: Section[]): number {
  const box = scroller.getBoundingClientRect()
  const cursor = view.state.selection.main.head
  const line = view.lineBlockAt(cursor)
  const seen = view.documentTop + line.bottom > box.top && view.documentTop + line.top < box.bottom
  const at = seen ? cursor : view.lineBlockAtHeight(box.top + 60 - view.documentTop).from
  return list.findLastIndex((h) => h.at <= at)
}

export function Outline({
  view,
  scroller,
  watchers,
  onClose,
}: {
  view: EditorView | null
  scroller: React.RefObject<HTMLElement | null>
  watchers: Set<(u: ViewUpdate) => void>
  onClose: () => void
}) {
  const [list, setList] = useState<Section[]>([])
  const [current, setCurrent] = useState(-1)
  const nav = useRef<HTMLElement>(null)

  useEffect(() => {
    const el = scroller.current
    if (!view || !el) return
    let frame = 0
    const look = () => {
      frame = 0
      const list = headings(view.state)
      setList(list)
      setCurrent(currentHeading(view, el, list))
    }
    const later = () => void (frame ||= requestAnimationFrame(look))
    const watch = (u: ViewUpdate) => {
      const more = u.transactions.some((t) => t.effects.some((e) => e.is(readOn)))
      if (u.docChanged || u.selectionSet || more || syntaxTree(u.startState) !== syntaxTree(u.state)) later()
    }
    watchers.add(watch)
    el.addEventListener('scroll', later, { passive: true })
    look()
    return () => {
      watchers.delete(watch)
      el.removeEventListener('scroll', later)
      cancelAnimationFrame(frame)
    }
  }, [view])

  useEffect(() => {
    nav.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' })
  }, [current])

  const top = Math.min(...list.map((h) => h.level))
  return (
    <nav className="outline" aria-label="Outline" ref={nav}>
      <header>
        <h2>Outline</h2>
        <IconButton icon="close" label="Hide outline" onClick={onClose} />
      </header>
      {list.map((h, i) => (
        <button
          key={i}
          type="button"
          title={h.title}
          aria-current={i === current ? 'location' : undefined}
          style={{ paddingLeft: 10 + (h.level - top) * 14 }}
          // The editor keeps the focus, so nothing flickers.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            if (!view) return
            view.focus()
            view.dispatch({
              selection: { anchor: h.from },
              effects: EditorView.scrollIntoView(h.at, { y: 'start', yMargin: 24 }),
            })
          }}
        >
          {h.title || 'Untitled'}
        </button>
      ))}
      {!list.length && <p>Headings in this note are listed here. Start a line with # to make one.</p>}
    </nav>
  )
}
