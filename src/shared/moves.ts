import { basename, dirname, join } from './paths.ts'

/** Something picked in the file list. */
export interface Item {
  path: string
  folder: boolean
}

const inside = (path: string, folder: string) => path.startsWith(folder + '/')

/** Leaves out anything that's already inside a picked folder. */
export function outermost(items: Item[]): Item[] {
  const folders = items.filter((i) => i.folder)
  return items.filter((i) => !folders.some((f) => inside(i.path, f.path)))
}

/** Every file that picked items stand for. */
export function filesIn(paths: string[], items: Item[]): string[] {
  const out = new Set<string>()
  for (const i of outermost(items)) for (const p of paths) if (i.folder ? inside(p, i.path) : p === i.path) out.add(p)
  return [...out]
}

/** What picked items would move, leaving out those already there and folders dropped into themselves. */
export function movable(items: Item[], into: string): Item[] {
  return outermost(items).filter(
    (i) => dirname(i.path) !== into && !(i.folder && (into === i.path || inside(into, i.path))),
  )
}

/** The renames that move items into a folder, keeping what's inside picked folders together. */
export function planMove(paths: string[], items: Item[], into: string): [from: string, to: string][] {
  const taken = new Set(paths)
  return movable(items, into).flatMap((i) => {
    const to = join(into, basename(i.path))
    return filesIn(paths, [i])
      .map((p): [string, string] => [p, to + p.slice(i.path.length)])
      .filter(([, b]) => !(basename(b) === '.keep' && taken.has(b))) // that folder is already remembered
  })
}
