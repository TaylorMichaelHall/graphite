// Smoke test for the finished AppImage: create a vault, write, quit, reopen.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright-core'
import { pdf, wav } from './samples.mjs'

const release = path.resolve(import.meta.dirname, '../release')
const { version } = JSON.parse(await readFile(path.join(release, '../package.json'), 'utf8'))
const file =
  process.argv[2] ??
  path.join(
    release,
    (await readdir(release)).find((f) => f.startsWith(`Graphite-${version}-`) && f.endsWith('.AppImage')),
  )
const home = await mkdtemp(path.join(tmpdir(), 'graphite-app-'))
const run = path.join(home, 'run')
await mkdir(run, { mode: 0o700 })

async function start(port) {
  const app = spawn(file, ['--ozone-platform=headless', `--remote-debugging-port=${port}`], {
    env: { ...process.env, HOME: home, XDG_CONFIG_HOME: path.join(home, '.config'), XDG_RUNTIME_DIR: run },
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  let log = ''
  app.stderr.on('data', (d) => (log += d))
  for (let i = 0; ; i++) {
    try {
      const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`)
      const page = browser.contexts()[0].pages()[0]
      await page.waitForSelector('h1', { timeout: 5000 })
      return { app, page, browser, port }
    } catch (e) {
      if (i > 60) throw new Error(`${e.message}\n${log}`)
      await new Promise((r) => setTimeout(r, 250))
    }
  }
}
/** Closes it the way logging out does. */
async function stop({ app, browser, port }) {
  await browser.close()
  const gone = new Promise((r) => app.once('exit', r))
  process.kill(+pids(port)[0], 'SIGTERM')
  await Promise.race([
    gone,
    new Promise((_, no) => setTimeout(() => no(new Error('The app didn’t exit.')), 10_000).unref()),
  ])
}
/** The app's main process, known by its port, then everything it started. */
const pids = (port) => {
  const all = execFileSync('ps', ['-ww', '-eo', 'pid=,ppid=,args='], { encoding: 'utf8' })
    .trim()
    .split('\n')
    .map((l) =>
      l
        .trim()
        .match(/^(\d+)\s+(\d+)\s+(.*)$/)
        .slice(1),
    )
  const found = all
    .filter(
      ([, , a]) =>
        /^\S*graphite-bin /.test(a) && a.includes(`--remote-debugging-port=${port}`) && !a.includes('--type='),
    )
    .map(([p]) => p)
  for (const f of found) for (const [p, parent] of all) if (parent === f) found.push(p)
  return found
}

try {
  const a = await start(19333)
  await a.page.locator('input[type=password]').nth(0).fill('packaged test')
  await a.page.locator('input[type=password]').nth(1).fill('packaged test')
  await a.page.click('button.primary')
  await a.page.click('.cm-content')
  await a.page.keyboard.type('Written in the AppImage')
  // Players and PDFs, whose parts are loaded from inside the app's archive.
  for (const [name, data] of [
    ['talk.wav', wav(3)],
    ['paper.pdf', pdf('Read in the AppImage')],
  ])
    await a.page.evaluate(
      ([n, b]) => window.bridge.call('attach', [n, Uint8Array.from(atob(b), (c) => c.charCodeAt(0))]),
      [name, data.toString('base64')],
    )
  await a.page.click('.tree [data-key="attachments/"]')
  await a.page.click('.tree [data-key="attachments/paper.pdf"]')
  await a.page.waitForSelector('.pdf-text >> text="Read in the AppImage"', { state: 'attached' })
  await a.page.click('.tree [data-key="attachments/talk.wav"]')
  await a.page.waitForFunction(() => Math.round(document.querySelector('.player audio')?.duration) === 3)
  await a.page.click('.today-button')
  await a.page.waitForSelector('.cm-content')
  const running = pids(a.port)
  assert(running.length >= 3)
  for (const p of running) assert.match(await readFile(`/proc/${p}/limits`, 'utf8'), /core file size\s+0\s+0/)
  // Chromium's sandbox is on, both here and when started from the app menu.
  const args = await Promise.all(running.map((p) => readFile(`/proc/${p}/cmdline`, 'utf8')))
  assert(!args.join().includes('--no-sandbox'), 'started without the sandbox')
  const page = running[args.findIndex((x) => x.includes('--type=renderer'))]
  assert.match(await readFile(`/proc/${page}/status`, 'utf8'), /^Seccomp:\s+2$/m)
  await stop(a)

  const b = await start(19334)
  await b.page.fill('input[type=password]', 'packaged test')
  await b.page.click('button.primary')
  await b.page.waitForSelector('.cm-content')
  assert.match(await b.page.innerText('.cm-content'), /Written in the AppImage/)
  await stop(b)
  execFileSync(file, ['--appimage-extract', '*.desktop'], { cwd: home, stdio: 'ignore' })
  const entry = await readFile(path.join(home, 'squashfs-root/graphite.desktop'), 'utf8')
  assert.match(entry, /^Exec=/m)
  assert(!entry.includes('--no-sandbox'), 'the menu entry turns the sandbox off')
  assert.match(
    execFileSync(file, ['--appimage-updateinformation'], { encoding: 'utf8' }),
    /^gh-releases-zsync\|[^|]+\|[^|]+\|latest\|Graphite-\*-\w+\.AppImage\.zsync\s*$/,
  )
  console.log(`✓ ${path.basename(file)}`)
} finally {
  await rm(home, { recursive: true, force: true })
}
