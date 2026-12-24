import { useEffect, useRef, useState } from 'react'

/** How close to the top or bottom edge starts scrolling. */
const EDGE = 40

export interface Drag<T> {
  items: T
  /** Where a drop would go, or null if it wouldn't do anything. */
  into: string | null
}

/**
 * Dragging within a scrolling list. The browser's own drag and drop swallows the
 * mouse wheel, so this follows the pointer itself: the wheel works, and so does
 * holding the pointer near an edge. Escape cancels.
 */
export function useDrag<T>(o: {
  box: React.RefObject<HTMLElement | null>
  /** Which folder is under a point in the list, given its distance from the top of the content. */
  target: (y: number, items: T) => string | null
  /** The same for something outside the list. */
  elsewhere: (el: Element | null) => string | null
  drop: (items: T, into: string) => void
}) {
  const [drag, setDrag] = useState<Drag<T> | null>(null)
  const ghost = useRef<HTMLDivElement>(null)
  const latest = useRef(o)
  latest.current = o
  const stop = useRef<(() => void) | null>(null)
  /** Set while the click that ends a drag is still on its way. */
  const justDragged = useRef(false)
  useEffect(() => () => stop.current?.(), [])

  const start = (e: React.PointerEvent, pick: () => T) => {
    justDragged.current = false
    if (e.button !== 0 || e.shiftKey || e.ctrlKey || e.metaKey) return
    stop.current?.()
    const from = { x: e.clientX, y: e.clientY }
    let at = from
    let now: Drag<T> | null = null
    let frame = 0
    /** Over a target beside the list, where the list shouldn't scroll. */
    let aside = false

    const update = () => {
      const box = latest.current.box.current
      if (!now || !box) return
      const r = box.getBoundingClientRect()
      const over = at.x >= r.left && at.x <= r.right && at.y >= r.top && at.y <= r.bottom
      const into = over
        ? latest.current.target(at.y - r.top + box.scrollTop, now.items)
        : latest.current.elsewhere(document.elementFromPoint(at.x, at.y))
      aside = !over && into !== null
      if (into !== now.into) {
        now = { ...now, into }
        setDrag(now)
      }
      if (ghost.current) ghost.current.style.transform = `translate(${at.x + 14}px, ${at.y + 10}px)`
    }
    const tick = () => {
      const box = latest.current.box.current
      if (box) {
        const r = box.getBoundingClientRect()
        const near = !aside && at.x >= r.left - EDGE && at.x <= r.right + EDGE
        const up = r.top + EDGE - at.y
        const down = at.y - (r.bottom - EDGE)
        const pull = !near ? 0 : up > 0 ? -up : Math.max(down, 0)
        if (pull) box.scrollTop += Math.sign(pull) * Math.min(24, 2 + Math.abs(pull) / 4)
      }
      // Also catches the list moving under a still pointer, as when the wheel turns.
      update()
      frame = requestAnimationFrame(tick)
    }
    const move = (ev: PointerEvent) => {
      at = { x: ev.clientX, y: ev.clientY }
      if (now || Math.hypot(at.x - from.x, at.y - from.y) < 5) return
      now = { items: pick(), into: null }
      setDrag(now)
      document.body.classList.add('dragging')
      frame = requestAnimationFrame(tick)
    }
    const end = (keep: boolean) => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', cancel)
      window.removeEventListener('blur', cancel)
      window.removeEventListener('keydown', key, true)
      cancelAnimationFrame(frame)
      document.body.classList.remove('dragging')
      stop.current = null
      if (!now) return
      justDragged.current = true
      const { items, into } = now
      setDrag(null)
      if (keep && into !== null) latest.current.drop(items, into)
    }
    const up = (ev: PointerEvent) => {
      at = { x: ev.clientX, y: ev.clientY }
      update()
      end(true)
    }
    const cancel = () => end(false)
    const key = (ev: KeyboardEvent) => {
      if (!now) return
      ev.preventDefault()
      ev.stopPropagation()
      if (ev.key === 'Escape') cancel()
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', cancel)
    window.addEventListener('blur', cancel)
    window.addEventListener('keydown', key, true)
    stop.current = cancel
  }
  return { drag, ghost, start, justDragged }
}
