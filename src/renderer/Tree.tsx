import { useMemo, useState } from 'react'
import type { DailyNames } from '../shared/daily.ts'
import { dateOfDaily } from '../shared/daily.ts'
import { basename, dirname, isHidden, isImage, isMarkdown, join, titleOf } from '../shared/paths.ts'
import type { FileInfo } from '../shared/types.ts'
import type { MenuItem } from './ui.tsx'
import { ContextMenu, Icon } from './ui.tsx'

interface Folder {
  path: string
  folders: Map<string, Folder>
  files: string[]
}

function build(list: FileInfo[], hidden: boolean): Folder {
  const root: Folder = { path: '', folders: new Map(), files: [] }
  for (const { path } of list) {
    const keep = basename(path) === '.keep'
    if (isHidden(path) && !(keep && !isHidden(dirname(path) || 'x')) && !hidden) continue
    let at = root
    for (const part of path.split('/').slice(0, -1)) {
      let next = at.folders.get(part)
      if (!next) at.folders.set(part, (next = { path: join(at.path, part), folders: new Map(), files: [] }))
      at = next
    }
    if (!keep) at.files.push(path)
  }
  return root
}

const order = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare

export interface TreeActions {
  open(path: string): void
  import(): void
  newNote(folder: string): void
  newFolder(parent: string): void
  rename(path: string, folder: boolean): void
  remove(path: string, folder: boolean): void
  history(path: string): void
  export(path: string, folder: boolean): void
  move(path: string, folder: boolean, into: string): void
}

export function Tree({
  list,
  current,
  expanded,
  setExpanded,
  showHidden,
  daily,
  actions,
}: {
  list: FileInfo[]
  current: string | null
  expanded: string[]
  setExpanded: (e: string[]) => void
  showHidden: boolean
  daily: DailyNames
  actions: TreeActions
}) {
  const root = useMemo(() => build(list, showHidden), [list, showHidden])
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null)
  const [over, setOver] = useState<string | null>(null)
  const open = new Set(expanded)
  const toggle = (p: string) => setExpanded(open.has(p) ? expanded.filter((x) => x !== p) : [...expanded, p])

  const popup = (e: React.MouseEvent, items: MenuItem[]) => {
    e.preventDefault()
    e.stopPropagation()
    setMenu({ x: e.clientX, y: e.clientY, items })
  }
  const dropInto = (folder: string) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes('text/x-graphite')) return
      e.preventDefault()
      e.stopPropagation()
      setOver(folder)
    },
    onDragLeave: () => setOver(null),
    onDrop: (e: React.DragEvent) => {
      const raw = e.dataTransfer.getData('text/x-graphite')
      setOver(null)
      if (!raw) return
      e.preventDefault()
      e.stopPropagation()
      const { path, folder: isFolder } = JSON.parse(raw)
      if (dirname(path) !== folder && path !== folder && !(isFolder && folder.startsWith(path + '/')))
        actions.move(path, isFolder, folder)
    },
  })
  const drag = (path: string, folder: boolean) => ({
    draggable: true,
    onDragStart: (e: React.DragEvent) => {
      e.dataTransfer.setData('text/x-graphite', JSON.stringify({ path, folder }))
      e.dataTransfer.effectAllowed = 'move'
    },
  })

  const render = (f: Folder, depth: number): React.ReactNode => {
    // Newest day first reads better in a journal.
    const days = new Map(f.files.map((p) => [p, dateOfDaily(daily, p)?.getTime() ?? 0]))
    const inDaily = f.path === daily.dailyFolder || f.path.startsWith(daily.dailyFolder + '/')
    const byDay = (a: string, b: string) => days.get(b)! - days.get(a)! || order(a, b)
    const dir = daily.dailyFolder && inDaily && daily.dailyFormat.includes('/') ? -1 : 1
    return (
      <>
        {[...f.folders.values()]
          .sort((a, b) => dir * order(a.path, b.path))
          .map((sub) => (
            <li key={sub.path + '/'} role="treeitem" aria-expanded={open.has(sub.path)}>
              <button
                className={`row folder ${over === sub.path ? 'over' : ''}`}
                style={{ paddingLeft: 8 + depth * 14 }}
                onClick={() => toggle(sub.path)}
                onContextMenu={(e) =>
                  popup(e, [
                    { label: 'New note', run: () => actions.newNote(sub.path) },
                    { label: 'New folder', run: () => actions.newFolder(sub.path) },
                    { label: 'Rename or move', run: () => actions.rename(sub.path, true) },
                    { label: 'Export…', run: () => actions.export(sub.path, true) },
                    { label: 'Delete folder', danger: true, run: () => actions.remove(sub.path, true) },
                  ])
                }
                {...drag(sub.path, true)}
                {...dropInto(sub.path)}
              >
                <span className={`twist ${open.has(sub.path) ? 'open' : ''}`}>
                  <Icon name="right" />
                </span>
                <span className="name">{basename(sub.path)}</span>
              </button>
              {open.has(sub.path) && <ul role="group">{render(sub, depth + 1)}</ul>}
            </li>
          ))}
        {f.files.sort(byDay).map((p) => (
          <li key={p} role="treeitem" aria-selected={p === current}>
            <button
              className={`row ${p === current ? 'current' : ''}`}
              style={{ paddingLeft: 26 + depth * 14 }}
              title={p}
              onClick={() => actions.open(p)}
              onContextMenu={(e) =>
                popup(e, [
                  { label: 'Rename or move', run: () => actions.rename(p, false) },
                  { label: 'Earlier versions', run: () => actions.history(p) },
                  ...(isMarkdown(p) ? [{ label: 'Export…', run: () => actions.export(p, false) }] : []),
                  { label: 'Delete', danger: true, run: () => actions.remove(p, false) },
                ])
              }
              {...drag(p, false)}
            >
              <span className="name">{isMarkdown(p) ? titleOf(p) : basename(p)}</span>
              {!isMarkdown(p) && <Icon name={isImage(p) ? 'picture' : 'file'} />}
            </button>
          </li>
        ))}
      </>
    )
  }

  const empty = !root.folders.size && !root.files.length
  return (
    <div
      className={`tree ${over === '' ? 'over' : ''}`}
      {...dropInto('')}
      onContextMenu={(e) =>
        popup(e, [
          { label: 'New note', run: () => actions.newNote('') },
          { label: 'New folder', run: () => actions.newFolder('') },
        ])
      }
    >
      {empty ? (
        <div className="empty">
          <p>Notes you write appear here.</p>
          <button onClick={actions.import}>Import a folder of notes</button>
        </div>
      ) : (
        <ul role="tree" aria-label="Files">
          {render(root, 0)}
        </ul>
      )}
      {menu && <ContextMenu at={menu} items={menu.items} onClose={() => setMenu(null)} />}
    </div>
  )
}
