import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'

/** The license of every npm package whose files ended up in the app. */
export async function licenses(root, inputs) {
  /** Each package's folder, with the ones in it whose files are used. Those may have licenses of their own. */
  const dirs = new Map()
  for (const input of inputs) {
    const file = path.resolve(root, input.replace(/^\0+/, '').replace(/\?.*$/, ''))
    if (!file.includes(`${path.sep}node_modules${path.sep}`)) continue
    // The nearest package.json with a name; some packages have bare ones in subfolders.
    for (let dir = path.dirname(file); dir !== root; dir = path.dirname(dir)) {
      const manifest = path.join(dir, 'package.json')
      if (!existsSync(manifest) || !JSON.parse(await readFile(manifest, 'utf8')).version) continue
      dirs.set(dir, (dirs.get(dir) ?? new Set([dir])).add(path.dirname(file)))
      break
    }
  }
  const parts = await Promise.all(
    [...dirs].map(async ([dir, used]) => {
      const p = JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf8'))
      const files = (await Promise.all([...used].map(async (x) => (await readdir(x)).map((f) => path.join(x, f)))))
        .flat()
        .filter((f) => /^(licen[cs]e|copying|notice)/i.test(path.basename(f)))
      const texts = await Promise.all(files.map((f) => readFile(f, 'utf8')))
      return `${p.name} ${p.version} (${p.license ?? 'see below'})\n\n${texts.join('\n\n').trim() || 'No license file is included in the package.'}\n`
    }),
  )
  return `Graphite includes these packages. Electron's and Chromium's own licenses are in separate files.\n\n${[...new Set(parts)].sort().join(`\n${'-'.repeat(72)}\n\n`)}`
}
