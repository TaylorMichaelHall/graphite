const { execFileSync } = require('node:child_process')
const { open } = require('node:fs/promises')
const path = require('node:path')
const { repository } = require('../package.json')

/**
 * Lets AppImage managers (Gear Lever, AppImageUpdate, AppImageLauncher…) find new versions:
 * writes where releases are published into the space the AppImage runtime sets aside for it,
 * and makes the .zsync file that lets them download only what changed.
 */
exports.default = async ({ artifactPaths }) => {
  const extra = []
  for (const file of artifactPaths.filter((f) => f.endsWith('.AppImage'))) {
    const arch = file.match(/-([^-]+)\.AppImage$/)[1]
    const [, owner, repo] = repository.url.match(/github\.com\/([^/]+)\/(.+?)\.git$/)
    await embed(file, `gh-releases-zsync|${owner}|${repo}|latest|Graphite-*-${arch}.AppImage.zsync`)
    // Must come last: the .zsync file describes the finished AppImage.
    const name = path.basename(file)
    try {
      execFileSync('zsyncmake', ['-u', name, '-o', `${file}.zsync`, file], { stdio: 'pipe' })
      extra.push(`${file}.zsync`)
    } catch (e) {
      if (e.code !== 'ENOENT' || process.env.CI) throw e
      console.log('  • zsyncmake isn’t installed, so no .zsync file was made. Only releases need one.')
    }
  }
  return extra
}

/** Fills the .upd_info section of the AppImage's 64-bit ELF header. */
async function embed(file, info) {
  const fh = await open(file, 'r+')
  try {
    const read = async (at, length) => (await fh.read(Buffer.alloc(length), 0, length, at)).buffer
    const head = await read(0, 64)
    if (head.toString('latin1', 0, 5) !== '\x7fELF\x02') throw new Error(`${file} isn’t a 64-bit AppImage.`)
    const size = head.readUInt16LE(58)
    const count = head.readUInt16LE(60)
    const table = await read(Number(head.readBigUInt64LE(40)), size * count)
    const section = (i) => ({
      name: table.readUInt32LE(i * size),
      at: Number(table.readBigUInt64LE(i * size + 24)),
      length: Number(table.readBigUInt64LE(i * size + 32)),
    })
    const strings = section(head.readUInt16LE(62))
    const names = (await read(strings.at, strings.length)).toString('latin1')
    for (let i = 0; i < count; i++) {
      const s = section(i)
      if (names.slice(s.name, names.indexOf('\0', s.name)) !== '.upd_info') continue
      const data = Buffer.alloc(s.length)
      if (data.write(info) !== Buffer.byteLength(info) || info.length >= s.length)
        throw new Error('The update information is too long.')
      await fh.write(data, 0, data.length, s.at)
      return
    }
    throw new Error(`${file} has no space for update information.`)
  } finally {
    await fh.close()
  }
}
