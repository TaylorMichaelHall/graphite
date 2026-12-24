import { useEffect, useRef, useState } from 'react'
import { basename, isMarkdown, titleOf } from '../shared/paths.ts'
import type { Tabs } from './tabs.ts'
import type { MenuItem } from './ui.tsx'
import { ContextMenu, Icon, IconButton } from './ui.tsx'

export function TabBar({
  tabs,
  onPick,
  onClose,
  onMove,
  onNew,
}: {
  tabs: Tabs
  onPick: (id: number) => void
  onClose: (ids: number[]) => void
  onMove: (id: number, to: number) => void
  onNew: () => void
}) {
  const strip = useRef<HTMLDivElement>(null)
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null)
  const { list, active } = tabs
  useEffect(() => {
    strip.current?.querySelector('.tab.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [active, list.length])

  const drag = (e: React.PointerEvent<HTMLElement>, id: number) => {
    if (e.button !== 0) return
    const el = e.currentTarget
    const start = e.clientX
    let moving = false
    const move = (m: PointerEvent) => {
      if (!moving && Math.abs(m.clientX - start) < 6) return
      moving = true
      const all = [...strip.current!.querySelectorAll<HTMLElement>('.tab')]
      const at = all.indexOf(el)
      // Past the middle of a neighbour, they change places.
      const past = (x: HTMLElement | undefined, dir: number) => {
        const r = x?.getBoundingClientRect()
        return r && (m.clientX - (r.left + r.width / 2)) * dir > 0
      }
      if (past(all[at + 1], 1)) onMove(id, at + 1)
      else if (past(all[at - 1], -1)) onMove(id, at - 1)
    }
    const stop = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', stop)
      window.removeEventListener('pointercancel', stop)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', stop)
    window.addEventListener('pointercancel', stop)
  }

  return (
    <div className="tabs">
      <div
        ref={strip}
        className="strip"
        role="tablist"
        aria-label="Open notes"
        onWheel={(e) => {
          if (!e.deltaX) e.currentTarget.scrollLeft += e.deltaY
        }}
      >
        {list.map((t, i) => {
          const path = t.target?.path
          const name = !path ? 'New tab' : isMarkdown(path) ? titleOf(path) : basename(path)
          return (
            <div
              key={t.id}
              role="presentation"
              className={`tab ${t.id === active ? 'on' : ''}`}
              title={path}
              // The note keeps the focus, or the one switched to takes it.
              onMouseDown={(e) => e.preventDefault()}
              onPointerDown={(e) => {
                if (e.button === 0 && !(e.target as Element).closest('.close')) onPick(t.id)
                drag(e, t.id)
              }}
              onAuxClick={(e) => e.button === 1 && onClose([t.id])}
              onContextMenu={(e) => {
                e.preventDefault()
                const others = list.filter((x) => x !== t).map((x) => x.id)
                const right = list.slice(i + 1).map((x) => x.id)
                setMenu({
                  x: e.clientX,
                  y: e.clientY,
                  items: [
                    { label: 'Close', run: () => onClose([t.id]) },
                    { label: 'Close others', run: () => onClose(others) },
                    ...(right.length ? [{ label: 'Close those to the right', run: () => onClose(right) }] : []),
                  ],
                })
              }}
            >
              <button type="button" role="tab" aria-selected={t.id === active} onClick={() => onPick(t.id)}>
                {name}
              </button>
              <button type="button" className="close" aria-label={`Close ${name}`} onClick={() => onClose([t.id])}>
                <Icon name="close" />
              </button>
            </div>
          )
        })}
      </div>
      <IconButton icon="plus" label="New tab" onClick={onNew} />
      {menu && <ContextMenu at={menu} items={menu.items} onClose={() => setMenu(null)} />}
    </div>
  )
}
