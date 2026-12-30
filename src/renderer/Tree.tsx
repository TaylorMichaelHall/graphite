import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { DailyNames } from '../shared/daily.ts'
import type { Item } from '../shared/moves.ts'
import { movable } from '../shared/moves.ts'
import { basename, dirname, isImage, isMarkdown, titleOf } from '../shared/paths.ts'
import type { Row } from '../shared/tree.ts'
import { treeRows } from '../shared/tree.ts'
import type { FileInfo, FileSort } from '../shared/types.ts'
import type { MenuItem } from './ui.tsx'
import { ContextMenu, Icon, isMac } from './ui.tsx'
import { useDrag } from './useDrag.ts'

export interface TreeActions {
  open(path: string, tab?: boolean): void
  import(): void
  newNote(folder: string): void
  newFolder(parent: string): void
  rename(path: string, folder: boolean): void
  remove(items: Item[]): void
  marks(path: string): MenuItem[]
  history(path: string): void
  export(path: string, folder: boolean): void
  move(items: Item[], into: string): void
  moveDialog(items: Item[]): void
  openTrash(): void
  useForDaily(folder: string): void
}

/** Every row is this tall, so only the ones in view need drawing. Matches .tree .row in styles.css. */
const ROW = 28
const PAD = 4
/** Where a drag onto the trash goes. No path starts with a slash. */
const TRASH = '/trash'
/** Rows drawn beyond each edge, so fast scrolling doesn't show gaps. */
const SPARE = 10

const itemOf = (key: string): Item =>
  key.endsWith('/') ? { path: key.slice(0, -1), folder: true } : { path: key, folder: false }

const labelOf = ({ path, folder }: Item) => (!folder && isMarkdown(path) ? titleOf(path) : basename(path))

export function Tree({
  list,
  current,
  expanded,
  setExpanded,
  showHidden,
  sort,
  newestDaysFirst,
  daily,
  trashed,
  actions,
}: {
  list: FileInfo[]
  current: string | null
  expanded: string[]
  setExpanded: (e: string[]) => void
  showHidden: boolean
  sort: FileSort
  newestDaysFirst: boolean
  daily: DailyNames
  /** How many files are in the trash. */
  trashed: number
  actions: TreeActions
}) {
  const rows = useMemo(
    () => treeRows(list, { expanded, hidden: showHidden, sort, newestDaysFirst, daily }),
    [list, expanded, showHidden, sort, newestDaysFirst, daily.dailyFolder, daily.dailyFormat],
  )
  const at = useMemo(() => new Map(rows.map((r, i) => [r.key, i])), [rows])
  const box = useRef<HTMLDivElement>(null)
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null)

  // ---- picking

  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set())
  /** Only rows that are showing count, so nothing out of sight gets moved or deleted. */
  const picked = useMemo(() => new Set([...chosen].filter((k) => at.has(k))), [chosen, at])
  /** The row the keyboard is on. */
  const [cursor, setCursor] = useState<string | null>(null)
  /** Where a Shift+click or Shift+arrow range starts. */
  const anchor = useRef<string | null>(null)
  const clear = () => setChosen(new Set())
  const range = (to: string, keep: Iterable<string> = []) => {
    const end = at.get(to)!
    const start = at.get(anchor.current ?? current ?? to) ?? end
    const keys = rows.slice(Math.min(start, end), Math.max(start, end) + 1).map((r) => r.key)
    setChosen(new Set([...keep, ...keys]))
    setCursor(to)
  }
  const toggle = (key: string) => {
    // The open note already looks picked if it was just clicked, so it counts.
    const next = new Set(!picked.size && current && anchor.current === current && at.has(current) ? [current] : picked)
    if (!next.delete(key)) next.add(key)
    setChosen(next)
    anchor.current = key
    setCursor(key)
  }
  /** What an action on a row applies to: everything picked if it's one of them, otherwise just that row. */
  const actOn = (key: string): Item[] =>
    (picked.has(key) ? rows.filter((r) => picked.has(r.key)).map((r) => r.key) : [key]).map(itemOf)

  const trash = (items: Item[]) => {
    clear()
    actions.remove(items)
  }

  const fold = (path: string, open: boolean) =>
    setExpanded(open ? [...new Set([...expanded, path])] : expanded.filter((x) => x !== path))
  const activate = (r: Row) => (r.folder ? fold(r.path, !r.open) : actions.open(r.path))
  const click = (e: React.MouseEvent, r: Row) => {
    if (justDragged.current) return
    const extra = e.ctrlKey || e.metaKey
    if (e.shiftKey) return range(r.key, extra ? picked : [])
    if (extra) return toggle(r.key)
    clear()
    anchor.current = r.key
    setCursor(r.key)
    activate(r)
  }

  // ---- dragging

  const { drag, ghost, start, justDragged } = useDrag<Item[]>({
    box,
    target: (y, items) => {
      const r = rows[Math.floor((y - PAD) / ROW)]
      // Dropping on a file means the folder it's in.
      const into = !r || y < PAD ? '' : r.folder ? r.path : dirname(r.path)
      return movable(items, into).length ? into : null
    },
    elsewhere: (el) => (el?.closest('.trash-row') ? TRASH : null),
    drop: (items, into) => {
      clear()
      if (into === TRASH) return trash(items)
      actions.move(items, into)
    },
  })
  const into = drag?.into ?? null
  // Waiting over a closed folder opens it.
  useEffect(() => {
    if (!into || into === TRASH || expanded.includes(into)) return
    const t = setTimeout(() => fold(into, true), 700)
    return () => clearTimeout(t)
  }, [into])

  // ---- which rows are in view

  const [view, setView] = useState({ from: 0, to: 60 })
  const measure = () => {
    const el = box.current
    if (!el) return
    const from = Math.max(0, Math.floor(el.scrollTop / ROW) - SPARE)
    const to = Math.ceil((el.scrollTop + el.clientHeight) / ROW) + SPARE
    setView((v) => (v.from === from && v.to === to ? v : { from, to }))
  }
  useLayoutEffect(() => {
    measure()
    const o = new ResizeObserver(measure)
    o.observe(box.current!)
    return () => o.disconnect()
  }, [])
  useLayoutEffect(measure, [rows.length])
  const show = (key: string) => {
    const el = box.current
    const i = at.get(key)
    if (!el || i === undefined) return
    const top = PAD + i * ROW
    if (top < el.scrollTop) el.scrollTop = top - ROW
    else if (top + ROW > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW * 2 - el.clientHeight
  }
  // Opening a note from anywhere brings its row into view, once it's listed. When the
  // open note is only being moved, the list stays put.
  const shown = useRef<{ path: string | null; listed: boolean }>({ path: null, listed: false })
  useLayoutEffect(() => {
    const last = shown.current
    if (current === last.path && last.listed) return
    const listed = !!current && list.some((f) => f.path === current)
    const moved = last.listed && current !== last.path && !list.some((f) => f.path === last.path)
    shown.current = { path: current, listed }
    if (listed && !moved) show(current)
  }, [current, list])

  // ---- keyboard

  const typed = useRef({ text: '', time: 0 })
  const go = (i: number, extend = false) => {
    const r = rows[Math.max(0, Math.min(rows.length - 1, i))]
    if (!r) return
    if (extend) {
      anchor.current ??= cursor ?? r.key
      range(r.key)
    } else {
      clear()
      anchor.current = r.key
      setCursor(r.key)
    }
    show(r.key)
  }
  const onKeyDown = (e: React.KeyboardEvent) => {
    const i = at.get(cursor ?? current ?? '') ?? -1
    const r = rows[i]
    const m = isMac ? e.metaKey : e.ctrlKey
    const page = Math.max(1, Math.floor(box.current!.clientHeight / ROW) - 1)
    const doing = r && (picked.size ? rows.filter((x) => picked.has(x.key)).map((x) => itemOf(x.key)) : [itemOf(r.key)])
    if (e.altKey) return
    if (e.key === 'ArrowDown') go(i + 1, e.shiftKey)
    else if (e.key === 'ArrowUp') go(i < 0 ? 0 : i - 1, e.shiftKey)
    else if (e.key === 'PageDown') go(i + page, e.shiftKey)
    else if (e.key === 'PageUp') go(i - page, e.shiftKey)
    else if (e.key === 'Home') go(0, e.shiftKey)
    else if (e.key === 'End') go(rows.length - 1, e.shiftKey)
    else if (e.key === 'ArrowRight' && r?.folder) r.open ? go(i + 1) : fold(r.path, true)
    else if (e.key === 'ArrowLeft' && r) {
      if (r.open) fold(r.path, false)
      else if (dirname(r.path)) go(at.get(`${dirname(r.path)}/`)!)
    } else if (e.key === 'Enter' && r) m && !r.folder ? actions.open(r.path, true) : activate(r)
    else if (e.key === ' ' && r) toggle(r.key)
    else if (e.key === 'Escape') clear()
    else if (e.key === 'F2' && r) actions.rename(r.path, r.folder)
    else if ((e.key === 'Delete' || (isMac && m && e.key === 'Backspace')) && doing) trash(doing)
    else if (m && e.key.toLowerCase() === 'a') setChosen(new Set(rows.map((x) => x.key)))
    else if (!m && e.key.length === 1) {
      // Typing jumps to the next row starting with what's typed.
      const t = typed.current
      const text = e.timeStamp - t.time < 700 ? t.text + e.key.toLowerCase() : e.key.toLowerCase()
      typed.current = { text, time: e.timeStamp }
      const from = Math.max(0, text.length > 1 ? i : i + 1)
      const next = [...rows.slice(from), ...rows.slice(0, from)].find((x) => x.name.toLowerCase().startsWith(text))
      if (next) go(at.get(next.key)!)
    } else return
    e.preventDefault()
  }

  // ---- menus

  const popup = (e: React.MouseEvent, items: MenuItem[]) => {
    e.preventDefault()
    e.stopPropagation()
    setMenu({ x: e.clientX, y: e.clientY, items })
  }
  const rowMenu = (e: React.MouseEvent, r: Row) => {
    const { path } = r
    const items = actOn(r.key)
    if (!picked.has(r.key)) clear()
    setCursor(r.key)
    if (items.length > 1)
      return popup(e, [
        { label: `Move ${items.length} items…`, run: () => actions.moveDialog(items) },
        { label: `Move ${items.length} items to trash`, run: () => trash(items) },
      ])
    if (r.folder)
      return popup(e, [
        { label: 'New note', run: () => actions.newNote(path) },
        { label: 'New folder', run: () => actions.newFolder(path) },
        { label: 'Rename or move', run: () => actions.rename(path, true) },
        { label: 'Export…', run: () => actions.export(path, true) },
        ...(path === daily.dailyFolder ? [] : [{ label: 'Use for daily notes', run: () => actions.useForDaily(path) }]),
        { label: 'Move to trash', run: () => trash(items) },
      ])
    popup(e, [
      ...actions.marks(path),
      { label: 'Open in new tab', run: () => actions.open(path, true) },
      { label: 'Rename or move', run: () => actions.rename(path, false) },
      { label: 'Earlier versions', run: () => actions.history(path) },
      ...(isMarkdown(path) ? [{ label: 'Export…', run: () => actions.export(path, false) }] : []),
      { label: 'Move to trash', run: () => trash(items) },
    ])
  }

  const rowId = (key: string) => `row-${at.get(key)}`
  const focused = cursor ?? current
  return (
    <>
      <div
        ref={box}
        className={`tree ${into === '' ? 'over' : ''}`}
        role="tree"
        aria-label="Files"
        aria-multiselectable="true"
        aria-activedescendant={focused && at.has(focused) ? rowId(focused) : undefined}
        tabIndex={0}
        onScroll={measure}
        onKeyDown={onKeyDown}
        onClick={(e) => !(e.target as HTMLElement).closest('.row') && !justDragged.current && clear()}
        onContextMenu={(e) =>
          popup(e, [
            { label: 'New note', run: () => actions.newNote('') },
            { label: 'New folder', run: () => actions.newFolder('') },
          ])
        }
      >
        {!rows.length ? (
          <div className="empty">
            <p>Notes you write appear here.</p>
            <button onClick={actions.import}>Import a folder of notes</button>
          </div>
        ) : (
          <div className="rows" style={{ height: rows.length * ROW }}>
            {rows.slice(view.from, view.to).map((r, n) => {
              const on = [
                'row',
                r.folder && 'folder',
                r.key === current && 'current',
                picked.has(r.key) && 'picked',
                r.key === focused && 'cursor',
                into && r.folder && r.path === into && 'over',
                into && r.path.startsWith(`${into}/`) && 'within',
              ]
              return (
                <div
                  key={r.key}
                  id={rowId(r.key)}
                  data-key={r.key}
                  role="treeitem"
                  aria-level={r.depth + 1}
                  aria-expanded={r.folder ? r.open : undefined}
                  aria-selected={picked.size ? picked.has(r.key) : r.key === current}
                  className={on.filter(Boolean).join(' ')}
                  style={{ top: (view.from + n) * ROW, paddingLeft: (r.folder ? 8 : 26) + r.depth * 14 }}
                  title={r.path}
                  onClick={(e) => click(e, r)}
                  onAuxClick={(e) => e.button === 1 && !r.folder && actions.open(r.path, true)}
                  onPointerDown={(e) =>
                    start(e, () => {
                      if (!picked.has(r.key)) clear()
                      return actOn(r.key)
                    })
                  }
                  onContextMenu={(e) => rowMenu(e, r)}
                >
                  {r.folder && (
                    <span className={`twist ${r.open ? 'open' : ''}`}>
                      <Icon name="right" />
                    </span>
                  )}
                  <span className="name">{r.name}</span>
                  {!r.folder && !isMarkdown(r.path) && <Icon name={isImage(r.path) ? 'picture' : 'file'} />}
                </div>
              )
            })}
          </div>
        )}
      </div>
      <button className={`trash-row ${into === TRASH ? 'over' : ''}`} onClick={actions.openTrash}>
        <Icon name="trash" />
        Trash
        {trashed > 0 && <span>{trashed.toLocaleString()}</span>}
      </button>
      {drag && (
        <div ref={ghost} className="drag-ghost">
          <strong>{drag.items.length > 1 ? `${drag.items.length} items` : labelOf(drag.items[0]!)}</strong>
          {into !== null && (
            <span>to {into === TRASH ? 'the trash' : into ? basename(into) : 'the top of the vault'}</span>
          )}
        </div>
      )}
      {menu && <ContextMenu at={menu} items={menu.items} onClose={() => setMenu(null)} />}
    </>
  )
}
