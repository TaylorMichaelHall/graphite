import type { DailyNames } from './daily.ts'
import { dateOfDaily } from './daily.ts'
import { basename, dirname, isHidden, isMarkdown, join, titleOf } from './paths.ts'
import type { FileInfo, FileSort } from './types.ts'

/** One line of the file list. */
export interface Row {
  /** The path, with a slash after folders. */
  key: string
  path: string
  folder: boolean
  name: string
  depth: number
  open: boolean
}

interface Folder {
  path: string
  folders: Map<string, Folder>
  files: FileInfo[]
}

function build(list: FileInfo[], hidden: boolean): Folder {
  const root: Folder = { path: '', folders: new Map(), files: [] }
  for (const file of list) {
    const { path } = file
    const keep = basename(path) === '.keep'
    if (isHidden(path) && !(keep && !isHidden(dirname(path) || 'x')) && !hidden) continue
    let at = root
    for (const part of path.split('/').slice(0, -1)) {
      let next = at.folders.get(part)
      if (!next) {
        next = { path: join(at.path, part), folders: new Map(), files: [] }
        at.folders.set(part, next)
      }
      at = next
    }
    if (!keep) at.files.push(file)
  }
  return root
}

const collate = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare

export interface RowOptions {
  expanded: string[]
  hidden: boolean
  sort: FileSort
  /** Lists daily notes by date, latest first, whatever the rest is sorted by. */
  newestDaysFirst: boolean
  daily: DailyNames
}

/** The lines showing in the file list, top to bottom. Folders come first and are always sorted by name. */
export function treeRows(list: FileInfo[], o: RowOptions): Row[] {
  const expanded = new Set(o.expanded)
  const rows: Row[] = []
  const down = o.sort === 'name-desc' ? -1 : 1
  const byName = (a: string, b: string) => down * collate(basename(a), basename(b)) || (a < b ? -1 : 1)
  const byTime = o.sort === 'newest' ? -1 : o.sort === 'oldest' ? 1 : 0

  const visit = (f: Folder, depth: number) => {
    const journal =
      o.newestDaysFirst && o.daily.dailyFolder !== '' && `${f.path}/`.startsWith(`${o.daily.dailyFolder}/`)
    const folders = [...f.folders.values()].sort((a, b) => {
      // Year and month folders follow the days in them.
      const dated = journal && /^\d/.test(basename(a.path)) && /^\d/.test(basename(b.path))
      return dated ? collate(b.path, a.path) : byName(a.path, b.path)
    })
    for (const { path } of folders) {
      const open = expanded.has(path)
      rows.push({ key: `${path}/`, path, folder: true, name: basename(path), depth, open })
      if (open) visit(f.folders.get(basename(path))!, depth + 1)
    }
    const days = new Map<FileInfo, number>()
    if (o.newestDaysFirst)
      for (const x of f.files) {
        const d = dateOfDaily(o.daily, x.path)
        if (d) days.set(x, d.getTime())
      }
    f.files.sort((a, b) => {
      const x = days.get(a)
      const y = days.get(b)
      if (x !== undefined && y !== undefined && x !== y) return y - x
      if ((x === undefined) !== (y === undefined)) return x === undefined ? 1 : -1
      return byTime * (a.time - b.time) || byName(a.path, b.path)
    })
    for (const { path } of f.files)
      rows.push({
        key: path,
        path,
        folder: false,
        name: isMarkdown(path) ? titleOf(path) : basename(path),
        depth,
        open: false,
      })
  }
  visit(build(list, o.hidden), 0)
  return rows
}
