import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { _electron } from 'playwright-core'

const root = path.resolve(import.meta.dirname, '..')
export const base = await mkdtemp(path.join(tmpdir(), 'graphite-e2e-'))
export const cleanup = () => rm(base, { recursive: true, force: true })

/** Starts the app with its own config, home and runtime folders, off screen. */
export async function launch(name, { executablePath, args = ['.'] } = {}) {
  const home = path.join(base, name)
  const dirs = { config: path.join(home, 'config'), run: path.join(home, 'run'), vault: path.join(home, 'vault') }
  await mkdir(dirs.run, { recursive: true, mode: 0o700 })
  await mkdir(dirs.config, { recursive: true })
  const app = await _electron.launch({
    cwd: root,
    executablePath,
    args: [...args, '--ozone-platform=headless'],
    env: {
      ...process.env,
      HOME: home,
      XDG_CONFIG_HOME: path.join(home, 'xdg'),
      XDG_RUNTIME_DIR: dirs.run,
      GRAPHITE_CONFIG_DIR: dirs.config,
    },
  })
  const page = await app.firstWindow()
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setBounds({ x: 0, y: 0, width: 1240, height: 860 }),
  )
  page.setDefaultTimeout(10_000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.stack ?? e.message))
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  return { app, page, home, errors, ...dirs, close: () => closeApp(app, page) }
}

async function closeApp(app) {
  const gone = new Promise((r) => app.process().once('exit', r))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close()).catch(() => {})
  await gone
}

export const editorText = (page) =>
  page.evaluate(
    () =>
      document.querySelector('.cm-content').cmTile?.view?.state.doc.toString() ??
      document.querySelector('.cm-content').cmView?.view?.state.doc.toString() ??
      null,
  )

/** Every byte written under a folder. */
export async function everyFile(dir) {
  const out = []
  for (const f of await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => []))
    if (f.isFile()) {
      const p = path.join(f.parentPath, f.name)
      out.push([p, await readFile(p).catch(() => Buffer.alloc(0))])
    }
  return out
}
