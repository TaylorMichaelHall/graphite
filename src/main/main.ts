import { existsSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import v8 from 'node:v8'
import vm from 'node:vm'
import type { MenuItemConstructorOptions, OpenDialogOptions } from 'electron'
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeTheme,
  powerMonitor,
  session as sessions,
  shell,
} from 'electron'
import { findVaults } from '../core/obsidian.ts'
import { RELEASES } from '../core/releases.ts'
import { writeAtomic } from '../core/store.ts'
import type { Api, Events } from '../shared/api.ts'
import { basename, join } from '../shared/paths.ts'
import type { Settings } from '../shared/types.ts'
import { Config } from './config.ts'
import { disableCoreDumps } from './coredumps.ts'
import { runExport } from './export.ts'
import { checkFolder, Session } from './session.ts'
import { Updates } from './updates.ts'

// ---- where Chromium keeps its files
//
// Chromium wants a profile folder for caches and the like. On Linux it goes in
// the user's runtime directory, which lives in memory, and everywhere the
// window uses a session that is never saved.
app.setName('graphite')
if (process.env.GRAPHITE_CONFIG_DIR) app.setPath('userData', process.env.GRAPHITE_CONFIG_DIR)
else app.setPath('userData', path.join(app.getPath('appData'), 'graphite'))
const runtime = process.env.XDG_RUNTIME_DIR
if (process.platform === 'linux' && runtime && existsSync(runtime)) {
  const dir = path.join(runtime, 'graphite')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  app.setPath('sessionData', dir)
  app.setPath('crashDumps', path.join(dir, 'crashes'))
}
app.enableSandbox()
disableCoreDumps()

const config = new Config(path.join(app.getPath('userData'), 'vaults.json'))
let win: BrowserWindow | null = null
let current: Session | null = null
let settings: Settings | null = null
let closing: Promise<void> = Promise.resolve()
let lastActivity = Date.now()
let flushed: (() => void) | null = null
let quitting = false

const send = <K extends keyof Events>(name: K, value: Events[K]) => {
  if (name === 'settings') applySettings(value as Settings)
  if (win && !win.isDestroyed()) win.webContents.send('event:' + name, value)
}

const updates = new Updates(app.getVersion(), (s) => send('update', s))

function open(): Session {
  if (!current) throw new Error('The vault is locked.')
  return current
}

function applySettings(s: Settings) {
  settings = s
  updates.use(s.updates === true)
  // So menus and file dialogs match the window.
  nativeTheme.themeSource = s.theme
  if (win && !win.isDestroyed()) win.webContents.setZoomFactor(Math.min(2, Math.max(0.7, s.interfaceScale / 100)))
  const ses = sessions.fromPartition('graphite')
  ses.setSpellCheckerEnabled(s.spellcheck)
  if (s.spellcheck && process.platform !== 'darwin') {
    const known = ses.availableSpellCheckerLanguages
    const want = [app.getLocale(), app.getLocale().split('-')[0]!, 'en-US'].find((l) => known.includes(l))
    if (want) ses.setSpellCheckerLanguages([want])
  }
}

async function begin(make: () => Promise<Session>) {
  await closing
  if (current) throw new Error('Lock the open vault first.')
  current = await make()
  current.inUse = () => !!win?.isFocused() && Date.now() - lastActivity < 300_000
  lastActivity = Date.now()
  applySettings(await current.settings())
}

/** Asks the window to save what's being typed. Gives up after a few seconds. */
function flush(): Promise<void> {
  if (!win || win.isDestroyed() || !current) return Promise.resolve()
  return new Promise((resolve) => {
    const t = setTimeout(done, 4000)
    function done() {
      clearTimeout(t)
      flushed = null
      resolve()
    }
    flushed = done
    send('flush', null)
  })
}

let locking: Promise<void> | null = null
/** Saves, hides the notes, then finishes any upload and wipes the keys. */
function lock(finalSync = true): Promise<void> {
  locking ??= (async () => {
    await flush()
    const s = current
    current = null
    settings = null
    updates.use(false)
    nativeTheme.themeSource = 'system'
    if (s) {
      if (win && !win.isDestroyed()) {
        // End the window's process, so its memory goes with it. The handler
        // for that event loads the lock screen in a new one.
        // Not forcefullyCrashRenderer(): that can save a core dump to disk.
        process.kill(win.webContents.getOSProcessId(), 'SIGKILL')
      }
      closing = s
        .close(finalSync)
        .catch((e) => console.error('While locking:', e.message))
        .then(collectGarbage)
    }
    locking = null
  })()
  return locking
}

/** Clears decrypted text out of memory now instead of whenever V8 gets to it. */
function collectGarbage() {
  v8.setFlagsFromString('--expose-gc')
  ;(vm.runInNewContext('gc') as () => void)()
}

const pick = async (o: OpenDialogOptions) => {
  const r = await dialog.showOpenDialog(win!, o)
  return r.canceled ? null : (r.filePaths[0] ?? null)
}

type Handlers = { [K in keyof Api]: (...a: Parameters<Api[K]>) => ReturnType<Api[K]> | Promise<ReturnType<Api[K]>> }

const api: Handlers = {
  state: () => ({
    vaults: config.data.vaults.map((v) => ({
      path: v.path,
      name: path.basename(v.path),
      exists: existsSync(path.join(v.path, 'vault.json')),
    })),
    unlocked: current && { path: current.vault.folder.root, name: path.basename(current.vault.folder.root) },
    platform: process.platform,
    version: app.getVersion(),
    configPath: config.file,
  }),
  suggestFolder: async () =>
    (await checkFolder(path.join(homedir(), 'Graphite'))).kind === 'new' ? path.join(homedir(), 'Graphite') : '',
  pickFolder: async (title) => {
    const dir = await pick({ title, properties: ['openDirectory', 'createDirectory'] })
    return dir ? checkFolder(dir) : null
  },
  createVault: (dir, password) => begin(() => Session.create(path.resolve(dir), password, config, send)),
  unlock: (dir, password) => begin(() => Session.open(path.resolve(dir), password, config, send)),
  cloneVault: (dir, password, cfg) => begin(() => Session.clone(path.resolve(dir), password, cfg, config, send)),
  forgetVault: async (dir) => {
    config.remove(dir)
    await config.save()
  },
  lock: () => lock(),
  activity: () => {
    if (Date.now() - lastActivity > 60_000) current?.wake()
    lastActivity = Date.now()
  },

  list: () => open().vault.list(),
  readText: (p) => open().vault.readText(p),
  readBytes: (p) => open().vault.readBytes(p),
  saveText: (p, text, base) => open().vault.saveText(p, text, base),
  createNote: async (p, text) => {
    await open().vault.create(p, text)
    return p
  },
  createUnique: (p, text) => open().vault.createUnique(p, text),
  attach: async (name, data) => {
    const s = open()
    const { attachmentsFolder } = await s.settings()
    return s.vault.createUnique(join(attachmentsFolder.replace(/^\/+|\/+$/g, ''), name), data, true)
  },
  rename: (moves) => open().vault.rename(moves),
  remove: (paths) => open().vault.remove(paths),
  movedTo: (p) => open().vault.movedTo(p),
  history: (p) =>
    open()
      .vault.history(p)
      .map((v) => ({ ...v, deviceName: open().deviceName(v.device) })),
  versionText: (b) => open().vault.versionText(b),
  deleted: () => open().vault.deleted(),
  unused: () => open().vault.unused(),
  restore: (p, b) => open().vault.restore(p, b),
  undelete: (paths) => open().vault.undelete(paths),
  erase: (paths) => open().vault.erase(paths),
  appendCapture: (path, initial, entry) => open().vault.appendCapture(path, initial, entry),
  statistics: () => open().vault.statistics(),
  tasks: () => open().vault.tasks(),
  completeTask: (path, blob, offset) => open().vault.completeTask(path, blob, offset),
  search: async (q, filter) => {
    const s = open()
    return s.vault.search(q, filter, await s.settings())
  },
  tags: () => open().vault.tags(),
  backlinks: (p) => open().vault.backlinks(p),

  getSettings: () => open().settings(),
  setSettings: (patch) => open().setSettings(patch),
  getWorkspace: () => open().workspace(),
  setWorkspace: (w) => open().setWorkspace(w),

  syncStatus: () => open().status(),
  syncNow: () => open().syncNow(),
  getSync: () => open().syncConfig(),
  connectSync: (cfg) => open().useSync(cfg),
  disconnectSync: () => open().stopUsingSync(),
  devices: () => open().devices(),
  forgetDevice: async (id) => void (await open().forgetDevice(id)),

  recoveryParent: () =>
    pick({ title: 'Choose where to create a restored vault', properties: ['openDirectory', 'createDirectory'] }),
  restoreVault: (source, parent, password) => begin(() => Session.recover(source, parent, password, config, send)),
  listBackups: () => open().recovery.list(),
  inspectBackup: (source, password) => open().recovery.inspect(source, password),
  backupText: (p) => open().recovery.preview(p),
  recoverFile: (p) => open().recovery.restore(p),
  closeBackup: () => open().recovery.close(),
  backupStatus: () => open().backups.status(),
  chooseBackups: async () => {
    const s = open()
    const dir = await pick({ title: 'Choose a folder for backups', properties: ['openDirectory', 'createDirectory'] })
    if (dir) await s.backups.use(dir)
  },
  backUpNow: () => open().backups.run(),
  stopBackups: () => open().backups.use(null),

  changePassword: (a, b) => open().vault.changePassword(a, b),
  replaceKey: (a, b) => open().replaceKey(a, b),
  obsidianVaults: () => findVaults(homedir(), app.getPath('appData')),
  importFolder: async (known) => {
    const s = open()
    // The window may only name a vault we listed; anything else goes through the file dialog.
    const listed = known && (await findVaults(homedir(), app.getPath('appData'))).some((v) => v.path === known)
    const dir = listed
      ? known
      : await pick({ title: 'Choose an Obsidian vault or a folder of notes', properties: ['openDirectory'] })
    return dir ? s.importFrom(dir) : null
  },
  export: (req) => runExport(open().vault, req, win!, send),
  saveCopy: async (p) => {
    const s = open()
    const r = await dialog.showSaveDialog(win!, { title: 'Save an unencrypted copy', defaultPath: basename(p) })
    if (r.canceled || !r.filePath) return null
    await writeAtomic(r.filePath, await s.vault.readBytes(p))
    return r.filePath
  },
  storedFiles: async () => ({
    root: open().vault.folder.root,
    files: await open().vault.describe(),
    outside: [
      {
        path: config.file,
        what: 'Where your vaults are, and their backups, this device’s ID in each, and the window size',
      },
      ...[open().backups.status().folder].flatMap((f) =>
        f ? [{ path: f, what: 'Backups of this vault, encrypted like the vault itself' }] : [],
      ),
      {
        path: app.getPath('sessionData'),
        what:
          process.platform === 'linux' && runtime
            ? 'Browser engine files, kept in memory and gone after a restart'
            : 'Browser engine files. Your notes are never put here',
      },
    ],
  }),
  updateStatus: () => updates.status(),
  checkForUpdate: () => updates.check(),
  showUpdate: async () => {
    const { newer } = updates.status()
    await shell.openExternal(newer ? `${RELEASES}/tag/v${newer}` : RELEASES)
  },
  openExternal: async (url) => {
    if (!/^(https?|mailto):/i.test(url)) throw new Error('Graphite only opens web and email links.')
    await shell.openExternal(url)
  },
  flushed: () => flushed?.(),
}

ipcMain.handle('api', async (e, name: keyof Api, args: unknown[]) => {
  try {
    if (e.sender !== win?.webContents || e.senderFrame !== win.webContents.mainFrame) throw new Error('Not allowed.')
    if (!Object.hasOwn(api, name)) throw new Error('Unknown call.')
    return { ok: true, value: await (api[name] as (...a: unknown[]) => unknown)(...args) }
  } catch (err) {
    return { ok: false, error: (err as Error).message || String(err) }
  }
})

function createWindow() {
  const w = config.data.window
  win = new BrowserWindow({
    width: w?.width ?? 1180,
    height: w?.height ?? 800,
    ...(w?.x !== undefined ? { x: w.x, y: w.y } : {}),
    minWidth: 420,
    minHeight: 400,
    show: false,
    title: 'Graphite',
    icon: path.join(__dirname, 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      partition: 'graphite', // no "persist:", so nothing is written
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      devTools: !app.isPackaged,
    },
  })
  const wc = win.webContents
  if (w?.maximized) win.maximize()
  const show = () => {
    if (win && !win.isDestroyed() && !win.isVisible()) win.show()
  }
  win.once('ready-to-show', show)
  // On GNOME with Wayland, a hidden window may never say it's ready.
  wc.once('did-finish-load', () => setTimeout(show, 400))

  const ses = wc.session
  const allowed = (perm: string) => perm === 'clipboard-sanitized-write' || perm === 'fullscreen' // for video
  ses.setPermissionRequestHandler((_, perm, cb) => cb(allowed(perm)))
  ses.setPermissionCheckHandler((_, perm) => allowed(perm))
  // The window itself never touches the network. Sync happens in the main process.
  ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !/^(file|blob|data|devtools):/.test(d.url) }))
  ses.on('will-download', (e) => e.preventDefault())
  wc.setWindowOpenHandler(() => ({ action: 'deny' }))
  wc.on('will-navigate', (e) => e.preventDefault())

  wc.on('context-menu', (_, p) => {
    if (!p.isEditable && !p.selectionText) return
    const items: MenuItemConstructorOptions[] = p.dictionarySuggestions.map((s) => ({
      label: s,
      click: () => wc.replaceMisspelling(s),
    }))
    if (items.length) items.push({ type: 'separator' })
    if (p.isEditable) items.push({ role: 'cut', enabled: p.editFlags.canCut })
    items.push({ role: 'copy', enabled: p.editFlags.canCopy })
    if (p.isEditable) items.push({ role: 'paste' }, { type: 'separator' }, { role: 'selectAll' })
    Menu.buildFromTemplate(items).popup({ window: win! })
  })
  wc.on('render-process-gone', (_, d) => {
    if (d.reason !== 'killed') console.error('Window process ended:', d.reason)
    if (!quitting) setImmediate(loadPage)
  })

  win.on('close', (e) => {
    if (quitting) return
    e.preventDefault()
    quitting = true
    void (async () => {
      const b = win!.getNormalBounds()
      config.data.window = { ...b, maximized: win!.isMaximized() }
      await flush()
      win?.hide()
      const s = current
      current = null
      await s?.close(true).catch(() => {})
      await closing
      await config.save()
      app.exit(0)
    })()
  })
  win.on('focus', () => current?.wake())
  loadPage()
}

function loadPage() {
  if (!current) win?.webContents.setZoomFactor(1)
  if (win && !win.isDestroyed()) void win.loadFile(path.join(__dirname, 'renderer', 'index.html')).catch(() => {})
}

function setMenu() {
  if (process.platform !== 'darwin') return Menu.setApplicationMenu(null)
  Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]))
}

if (!app.requestSingleInstanceLock()) app.exit(0)
else {
  app.on('second-instance', () => {
    if (win?.isMinimized()) win.restore()
    win?.focus()
  })
  app.on('before-quit', (e) => {
    if (quitting || !win) return
    e.preventDefault()
    win.close()
  })
  app.on('window-all-closed', () => app.quit())
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => win?.close())
  void app.whenReady().then(() => {
    setMenu()
    createWindow()
    powerMonitor.on('suspend', () => {
      if (current && settings?.lockOnSuspend) void lock(false)
    })
    powerMonitor.on('lock-screen', () => {
      if (current && settings?.lockOnSuspend) void lock()
    })
    setInterval(() => {
      const min = settings?.autoLockMinutes ?? 0
      if (current && min > 0 && Date.now() - lastActivity > min * 60_000) void lock()
    }, 5000)
  })
}
