import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { dateOfDaily, ISO, isFormat } from '../shared/daily.ts'
import type { ObsidianVault, Settings } from '../shared/types.ts'
import { isVault } from './store.ts'

// Another app's settings, so every value is checked before use.
// biome-ignore lint/suspicious/noExplicitAny: the shape isn't ours to promise
const readJson = (file: string): Promise<Record<string, any> | null> =>
  readFile(file, 'utf8')
    .then(
      (s) => JSON.parse(s),
      () => null,
    )
    .catch(() => null)

/** Vaults Obsidian knows about on this computer, most recently used first. */
export async function findVaults(home: string, configHome: string): Promise<ObsidianVault[]> {
  const places = [
    path.join(configHome, 'obsidian'),
    path.join(home, '.var/app/md.obsidian.Obsidian/config/obsidian'), // Flatpak
    path.join(home, 'snap/obsidian/current/.config/obsidian'),
  ]
  const found = new Map<string, number>()
  for (const p of places) {
    const vaults = (await readJson(path.join(p, 'obsidian.json')))?.vaults
    for (const v of Object.values(vaults ?? {}) as { path?: unknown; ts?: unknown }[])
      if (typeof v?.path === 'string' && (await stat(v.path).catch(() => null))?.isDirectory())
        found.set(v.path, Number(v.ts) || 0)
  }
  return [...found].sort((a, b) => b[1] - a[1]).map(([p]) => ({ path: p, name: path.basename(p) }))
}

export interface Listing {
  files: string[]
  /** Folders with nothing in them. */
  empty: string[]
  /** Folders and links that couldn't be read. */
  failed: string[]
}

/** Everything worth importing. Hidden files and folders (.obsidian, .trash, .git) and encrypted vaults are left out. */
export async function listFiles(root: string): Promise<Listing> {
  const out: Listing = { files: [], empty: [], failed: [] }
  const walk = async (rel: string, above: string[]): Promise<void> => {
    const dir = path.join(root, rel)
    const real = await realpath(dir)
    if (above.includes(real)) return // a link back to a folder we're inside
    const items = await readdir(dir)
    if (await isVault(dir)) return
    const seen = items.filter((n) => !n.startsWith('.'))
    if (rel && !seen.length) out.empty.push(rel)
    for (const name of seen) {
      const p = rel ? `${rel}/${name}` : name
      try {
        const info = await stat(path.join(root, p)) // follows links, as Obsidian does
        if (info.isDirectory()) await walk(p, [...above, real])
        else if (info.isFile()) out.files.push(p)
      } catch {
        out.failed.push(p)
      }
    }
  }
  await walk('', [])
  out.files.sort()
  return out
}

export interface Plan extends Listing {
  settings: Partial<Settings>
  /** Obsidian's daily note name format, if the calendar can't read it. */
  otherFormat: string | null
}

/** Works out what to bring over, from the files and Obsidian's own settings. */
export async function plan(root: string): Promise<Plan> {
  const listing = await listFiles(root)
  const cfg = path.join(root, '.obsidian')
  const settings: Partial<Settings> = {}
  if (!(await stat(cfg).catch(() => null))) return { ...listing, settings, otherFormat: null }

  const periodic = (await readJson(path.join(cfg, 'plugins/periodic-notes/data.json')))?.daily
  const daily = periodic?.enabled ? periodic : await readJson(path.join(cfg, 'daily-notes.json'))
  const str = (x: unknown) => (typeof x === 'string' ? x.trim() : '')
  const folder = str(daily?.folder).split('/').filter(Boolean).join('/')
  const format = str(daily?.format) || ISO
  if (daily || listing.files.some((f) => dateOfDaily({ dailyFolder: '', dailyFormat: ISO }, f))) {
    settings.dailyFolder = folder
    if (isFormat(format)) settings.dailyFormat = format
  }
  const template = str(daily?.template)
  if (template) settings.dailyTemplate = template.replace(/^\/+/, '').replace(/(\.md)?$/i, '.md')

  const attachments = str((await readJson(path.join(cfg, 'app.json')))?.attachmentFolderPath)
  if (attachments && !attachments.startsWith('.')) settings.attachmentsFolder = attachments.replace(/^\/+|\/+$/g, '')
  return { ...listing, settings, otherFormat: isFormat(format) ? null : format }
}
