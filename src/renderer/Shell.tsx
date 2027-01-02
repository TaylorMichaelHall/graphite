import { useCallback, useEffect, useRef, useState } from 'react'
import type { DailyNames } from '../shared/daily.ts'
import { cleanFolder, dailyFiles, dailyPath, dateOfDaily, dayNamed, isoDate, planFormat } from '../shared/daily.ts'
import type { Item } from '../shared/moves.ts'
import { filesIn, outermost, planMove } from '../shared/moves.ts'
import { basename, checkName, dirname, isMarkdown, join, titleOf } from '../shared/paths.ts'
import { type SavedSearch, searchKey, searchLabel } from '../shared/search.ts'
import type {
  AppState,
  BackupStatus,
  DeletedInfo,
  ExportScope,
  FileSort,
  Settings as S,
  SyncStatus,
  UpdateStatus,
  Workspace,
} from '../shared/types.ts'
import { clockTime } from '../shared/writing.ts'
import { api, on } from './api.ts'
import { applyTheme } from './appearance.ts'
import { Calendar } from './Calendar.tsx'
import { ExportDialog } from './Export.tsx'
import { formatting } from './editor/setup.ts'
import type { Files } from './files.ts'
import { files } from './files.ts'
import { History } from './History.tsx'
import { ImportDialog } from './Import.tsx'
import type { NoteHandle, Target } from './NoteView.tsx'
import { NoteView, startingText } from './NoteView.tsx'
import { type Command, Commands, QuickOpen, Search, Tags as TagList } from './Palette.tsx'
import { Recovery } from './Recovery.tsx'
import type { Tab as SettingsTab } from './Settings.tsx'
import { describeSync, Settings } from './Settings.tsx'
import { Statistics } from './Statistics.tsx'
import { TabBar } from './TabBar.tsx'
import { Timeline } from './Timeline.tsx'
import { Trash } from './Trash.tsx'
import { Tree } from './Tree.tsx'
import type { How, Tabs } from './tabs.ts'
import { activeTab, blankTab, closeTabs, moveTab, newTabs, openIn, renameIn, replaceIn, stepTab } from './tabs.ts'
import { Unused } from './Unused.tsx'
import type { MenuItem } from './ui.tsx'
import { ask, ContextMenu, Icon, IconButton, isMac, mod, shortDate, wantsTab } from './ui.tsx'
import { Tasks, WritingDialog } from './Writing.tsx'

type Overlay =
  | { kind: 'tasks' | 'capture' | 'templates' | 'commands' | 'timeline' | 'recover' }
  | { kind: 'statistics'; links: boolean }
  | { kind: 'open' }
  | { kind: 'search'; q: string; saved?: SavedSearch }
  | { kind: 'settings'; tab: SettingsTab }
  | { kind: 'history'; path: string }
  | { kind: 'export'; scope: ExportScope }
  | { kind: 'import' }
  | { kind: 'trash' }
  | { kind: 'unused' }
  | { kind: 'tags' }
  | null

export function Shell({ app }: { app: AppState }) {
  const [focus, setFocus] = useState(false)
  const [typewriter, setTypewriter] = useState(false)
  const [ready, setReady] = useState(false)
  const [index, setIndex] = useState<Files>(files.current)
  const [settings, setSettings] = useState<S>(null!)
  const [ws, setWs] = useState<Workspace>(null!)
  const [update, setUpdate] = useState<UpdateStatus | null>(null)
  const [backup, setBackup] = useState<BackupStatus | null>(null)
  const [sync, setSync] = useState<SyncStatus>({
    state: 'off',
    pending: false,
    lastSync: null,
    progress: null,
    error: null,
  })
  const [tabs, setTabs] = useState<Tabs>(newTabs)
  const { target, back, forward } = activeTab(tabs)
  const [overlay, setOverlay] = useState<Overlay>(null)
  const [error, setError] = useState<string | null>(null)
  const [trash, setTrash] = useState<DeletedInfo[]>([])
  /** What was just deleted, and the note that was open, for a few seconds. */
  const [undo, setUndo] = useState<{ text: string; paths: string[]; open: string | null } | null>(null)
  const [today, setToday] = useState(() => new Date())
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  const [sorting, setSorting] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null)
  const now = useRef({ target, ws, settings, tabs })
  now.current = { target, ws, settings, tabs }
  /** The notes in tabs that have been looked at. They stay open, so switching back finds them as they were. */
  const handles = useRef(new Map<number, { current: NoteHandle | null }>())
  const handleOf = (id: number) => {
    let h = handles.current.get(id)
    if (!h) {
      h = { current: null }
      handles.current.set(id, h)
    }
    return h
  }
  for (const id of handles.current.keys()) if (!tabs.list.some((t) => t.id === id)) handles.current.delete(id)
  handleOf(tabs.active)
  /** The note showing. */
  const note = useRef({
    get current() {
      return handles.current.get(now.current.tabs.active)?.current ?? null
    },
  }).current
  const saveAll = useCallback(async () => {
    await Promise.all([...handles.current.values()].map((h) => h.current?.save()))
  }, [])
  const savedWs = useRef('')

  const fail = useCallback((e: unknown) => setError((e as Error).message), [])
  const refresh = useCallback(async () => {
    const [list, deleted] = await Promise.all([api.list(), api.deleted()])
    setIndex(files.set(list))
    setTrash(deleted)
  }, [])
  const daily = { dailyFolder: cleanFolder(settings?.dailyFolder ?? ''), dailyFormat: settings?.dailyFormat ?? '' }

  // ---- workspace: where you were, kept in the vault so it follows you

  /** What's folded in each note, as things are now in the open ones. */
  const withFolds = (saved: Workspace['folds']) => {
    const next = { ...saved }
    for (const t of now.current.tabs.list) {
      const h = handles.current.get(t.id)?.current
      if (!h || !t.target) continue
      const mine = h.folds()
      if (mine.length) next[t.target.path] = mine
      else delete next[t.target.path]
    }
    return next
  }

  const saveWorkspace = useCallback(async () => {
    const { ws, target } = now.current
    if (!ws) return
    const places = now.current.tabs.list.flatMap((t) => {
      if (!t.target) return []
      const at = handles.current.get(t.id)?.current?.position()
      return {
        path: t.target.path,
        cursor: at?.cursor ?? t.target.offset ?? 0,
        scroll: at?.scroll ?? t.target.scroll ?? 0,
      }
    })
    const here = places.find((p) => p.path === target?.path)
    const exists = new Set(files.current.list.map((f) => f.path))
    const folds = Object.fromEntries(Object.entries(withFolds(ws.folds)).filter(([p]) => exists.has(p)))
    const next = {
      ...ws,
      folds,
      tabs: places,
      lastFile: target?.path ?? null,
      cursor: here?.cursor ?? 0,
      scroll: here?.scroll ?? 0,
    }
    const json = JSON.stringify(next)
    if (json === savedWs.current) return
    savedWs.current = json
    await api.setWorkspace(next)
  }, [])

  useEffect(() => {
    if (!ready) return
    const t = setTimeout(() => void saveWorkspace().catch(() => {}), 2000)
    return () => clearTimeout(t)
  }, [ws, tabs, ready])

  /** A day's note wherever it's filed, or where it will go once written. */
  const dayPath = (d: Date, n: DailyNames = now.current.settings) =>
    dailyFiles(
      files.current.list.map((f) => f.path),
      n,
    ).get(isoDate(d)) ?? dailyPath(n, d)

  const open = useCallback((t: Target, how: How = 'push') => {
    setError(null)
    if (!files.current.list.some((f) => f.path === t.path)) {
      // Not written yet, or it's been filed somewhere else since.
      const day = dateOfDaily(now.current.settings, t.path)
      if (day) t = { ...t, path: dayPath(day) }
    }
    void note.current?.save()
    const folds = withFolds(now.current.ws?.folds ?? {})
    setTabs((s) => openIn(s, t, how))
    setWs((w) => {
      const dirs = t.path
        .split('/')
        .slice(0, -1)
        .map((_, i, a) => a.slice(0, i + 1).join('/'))
      return {
        ...w,
        folds,
        recent: [t.path, ...w.recent.filter((p) => p !== t.path)].slice(0, 30),
        expanded: [...new Set([...w.expanded, ...dirs])],
      }
    })
  }, [])

  const openDay = useCallback((d: Date, tab = false) => open({ path: dayPath(d) }, tab ? 'tab' : 'push'), [])

  const showTab = (id: number) => {
    if (id === now.current.tabs.active) return
    void note.current?.save()
    setTabs((s) => (s.list.some((t) => t.id === id) ? { ...s, active: id } : s))
    const path = now.current.tabs.list.find((t) => t.id === id)?.target?.path
    if (path) setWs((w) => ({ ...w, recent: [path, ...w.recent.filter((p) => p !== path)].slice(0, 30) }))
  }
  const shutTabs = (ids: number[], reopenable = true) => {
    // Leaving a note saves it, and what's folded in it.
    const folds = withFolds(now.current.ws.folds)
    setWs((w) => ({ ...w, folds }))
    setTabs((s) => closeTabs(s, ids, reopenable))
  }
  const reopenTab = () => {
    const { closed } = now.current.tabs
    const path = closed.findLast((p) => files.current.list.some((f) => f.path === p))
    if (!path) return
    setTabs((s) => ({ ...s, closed: s.closed.filter((p) => p !== path) }))
    open({ path }, 'tab')
  }
  const newTab = () => {
    void note.current?.save()
    setTabs(blankTab)
    setOverlay({ kind: 'open' })
  }

  useEffect(() => {
    void (async () => {
      const [s, w] = await Promise.all([api.getSettings(), api.getWorkspace()])
      applyTheme(s)
      await refresh()
      setSettings(s)
      setWs(w)
      savedWs.current = JSON.stringify(w)
      now.current.settings = s
      const known = (p: string) => files.current.list.some((f) => f.path === p) || !!dateOfDaily(s, p)
      const saved = w.tabs.filter((t) => known(t.path))
      const last = w.lastFile && known(w.lastFile) ? w.lastFile : null
      // Versions before tabs only note the last file.
      if (last && !saved.some((t) => t.path === last)) saved.push({ path: last, cursor: w.cursor, scroll: w.scroll })
      const places = saved.map((t) => ({ path: t.path, offset: t.cursor, scroll: t.scroll }))
      let start = newTabs(
        places,
        places.findIndex((t) => t.path === last),
      )
      if (s.openDailyOnUnlock || !last) {
        // Today takes the place of an earlier day, so days don't pile up.
        const path = dayPath(new Date(), s)
        const earlier = start.list.find((t) => t.target && dateOfDaily(s, t.target.path))
        if (earlier && !start.list.some((t) => t.target?.path === path))
          start = { ...replaceIn(start, earlier.id, path), active: earlier.id }
        else start = openIn(start, { path }, 'tab')
      }
      setTabs(start)
      setSync(await api.syncStatus())
      setBackup(await api.backupStatus())
      setUpdate(await api.updateStatus())
      setReady(true)
    })().catch(fail)

    let timer: ReturnType<typeof setTimeout> | undefined
    const offs = [
      on('files', () => {
        clearTimeout(timer)
        timer = setTimeout(() => void refresh().catch(() => {}), 60)
      }),
      on('sync', setSync),
      on('backup', setBackup),
      on('update', setUpdate),
      on('settings', (saved) => {
        const s = { ...saved, ...pendingPatch.current }
        setSettings(s)
        applyTheme(s)
      }),
      on('flush', async () => {
        try {
          await saveAll()
          clearTimeout(patchTimer.current)
          if (Object.keys(pendingPatch.current).length) await api.setSettings(pendingPatch.current)
          await saveWorkspace()
        } finally {
          await api.flushed()
        }
      }),
    ]
    return () => {
      for (const off of offs) off()
    }
  }, [])

  // Midnight, and the "synced 3 min ago" text.
  useEffect(() => {
    const t = setInterval(() => setToday(new Date()), 30_000)
    return () => clearInterval(t)
  }, [])

  useEffect(() => {
    let last = 0
    const ping = () => {
      if (Date.now() - last < 10_000) return
      last = Date.now()
      void api.activity()
    }
    const events = ['keydown', 'mousemove', 'mousedown', 'wheel'] as const
    for (const e of events) window.addEventListener(e, ping, { passive: true })
    const blur = () => void saveAll()
    // On Linux the middle button pastes. Clicking a tab or a file with it shouldn't also paste into the note.
    const middle = (e: MouseEvent) => {
      if (e.button === 1 && !(e.target as Element).closest('input, textarea, .cm-content')) e.preventDefault()
    }
    window.addEventListener('mouseup', middle)
    window.addEventListener('blur', blur)
    return () => {
      for (const e of events) window.removeEventListener(e, ping)
      window.removeEventListener('blur', blur)
      window.removeEventListener('mouseup', middle)
    }
  }, [])

  // ---- actions

  const newNote = async (folder: string) => {
    try {
      const path = await api.createUnique(join(folder, 'Untitled.md'), '')
      await refresh()
      setFocus(false)
      open({ path, naming: true })
    } catch (e) {
      fail(e)
    }
  }
  const createNamed = async (name: string, tab = false) => {
    try {
      const path = checkName(name.replace(/\.md$/i, '')) + '.md'
      const day = dayNamed(daily, path.slice(0, -3)) ?? dateOfDaily(daily, path)
      if (day) return openDay(day, tab)
      await api.createNote(path, '')
      await refresh()
      open({ path }, tab ? 'tab' : 'push')
    } catch (e) {
      fail(e)
    }
  }
  const followLink = (t: string, heading: string, tab = false) => {
    if (!t) return target && open({ path: target.path, heading })
    const path = files.current.resolver.resolve(t)
    if (path) open({ path, heading: heading || undefined }, tab ? 'tab' : 'push')
    else void createNamed(t, tab)
  }
  const under = (folder: string) => index.list.map((f) => f.path).filter((p) => p.startsWith(folder + '/'))

  const moveInto = async (items: Item[], into: string) => {
    const moves = planMove(
      index.list.map((f) => f.path),
      items,
      into,
    )
    if (!moves.length) return
    await applyMoves(moves)
    const folders = outermost(items).filter((i) => i.folder)
    const fix = (p: string) => {
      const f = folders.find((i) => p === i.path || p.startsWith(i.path + '/'))
      return f ? join(into, basename(f.path)) + p.slice(f.path.length) : p
    }
    setWs((w) => ({ ...w, expanded: [...new Set(w.expanded.map(fix))] }))
  }
  const moveDialog = (items: Item[]) =>
    void ask({
      title: `Move ${items.length} items`,
      label: 'Folder',
      body: 'A new folder is made if it doesn’t exist. Leave it empty for the top of the vault. Links are updated.',
      value: '',
      confirm: 'Move',
      run: async (v) => moveInto(items, v.trim() ? checkName(v) : ''),
    })
  const moveTo = async (path: string, folder: boolean, to: string) => {
    await applyMoves(folder ? under(path).map((p) => [p, to + p.slice(path.length)]) : [[path, to]])
    if (folder)
      setWs((w) => ({
        ...w,
        expanded: w.expanded.map((p) => (p === path || p.startsWith(path + '/') ? to + p.slice(path.length) : p)),
      }))
  }
  const applyMoves = async (moves: [string, string][]) => {
    const map = new Map(moves)
    await saveAll()
    // Each open note that's moving holds its saves until the files have their new names.
    let run = () => api.rename(moves)
    for (const t of now.current.tabs.list) {
      const h = handles.current.get(t.id)?.current
      const to = t.target && map.get(t.target.path)
      if (!h || !to) continue
      const next = run
      run = () => h.move(to, next)
    }
    await run()
    await refresh()
    const fix = (p: string) => map.get(p) ?? p
    setTabs((s) => renameIn(s, fix))
    setWs((w) => ({
      ...w,
      recent: w.recent.map(fix),
      favorites: [...new Set(w.favorites.map(fix))],
      pinned: [...new Set(w.pinned.map(fix))],
      folds: Object.fromEntries(Object.entries(w.folds).map(([p, k]) => [fix(p), k])),
    }))
  }

  /** Days with nothing written have no file to move, so their tabs just go to where they'd be now. */
  const refileDays = (next: DailyNames) =>
    setTabs((s) =>
      s.list.reduce((all, t) => {
        const day = t.target && dateOfDaily(daily, t.target.path)
        if (!day || files.current.list.some((f) => f.path === t.target!.path)) return all
        return replaceIn(all, t.id, dayPath(day, next))
      }, s),
    )
  const useForDaily = async (dailyFolder: string) => {
    await saveAll()
    await refresh()
    setSettings(await api.setSettings({ dailyFolder }))
    refileDays({ ...daily, dailyFolder })
  }

  /** Changes how daily notes are named, taking the existing ones along so the calendar still finds them. */
  const changeDailyFormat = async (dailyFormat: string) => {
    if (dailyFormat === daily.dailyFormat) return
    const next = { ...daily, dailyFormat }
    await saveAll()
    const list = await api.list()
    const { moves, blocked } = planFormat(
      list.map((f) => f.path),
      daily,
      dailyFormat,
    )
    const apply = async () => {
      if (moves.length) await applyMoves(moves)
      setSettings(await api.setSettings({ dailyFormat }))
      refileDays(next)
    }
    if (!moves.length && !blocked.length) return apply().catch(fail)
    const n = moves.length
    await ask({
      title: 'Change the date format?',
      body: [
        n > 0 &&
          `${n === 1 ? 'Your daily note is' : `Your ${n.toLocaleString()} daily notes are`} renamed to match, like “${dailyPath({ ...next, dailyFolder: '' }, new Date()).slice(0, -3)}”. Links to them are updated.`,
        blocked.length > 0 &&
          `${blocked.length === 1 ? 'One keeps its name' : `${blocked.length} keep their names`}, because another note already has the new one: ${blocked.slice(0, 3).join(', ')}${blocked.length > 3 ? '…' : ''}`,
      ]
        .filter(Boolean)
        .join(' '),
      confirm: n ? 'Change and rename' : 'Change format',
      run: apply,
    })
  }

  const renameDialog = (path: string, folder: boolean) =>
    void ask({
      title: folder ? 'Rename or move folder' : 'Rename or move',
      body: 'Links to it are updated. Use / to put it in a folder.',
      value: path,
      confirm: 'Rename',
      run: async (v) => {
        let to = checkName(v)
        if (!folder && isMarkdown(path) && !isMarkdown(to)) to += '.md'
        if (to !== path) await moveTo(path, folder, to)
      },
    })

  /** Moves files to the trash straight away: it's easily undone, so there's no need to ask. */
  const remove = (items: Item[]) => toTrash(items).catch(fail)
  const toTrash = async (items: Item[]) => {
    const paths = filesIn(
      index.list.map((f) => f.path),
      items,
    )
    if (!paths.length) return
    const { path } = items[0]!
    const name = isMarkdown(path) ? titleOf(path) : basename(path)
    await saveAll()
    await api.remove(paths)
    const open = target && paths.includes(target.path) ? target.path : null
    const shut = now.current.tabs.list.filter((t) => t.target && paths.includes(t.target.path)).map((t) => t.id)
    if (shut.length) shutTabs(shut, false)
    setUndo({ text: `Moved ${items.length > 1 ? `${items.length} items` : name} to the trash`, paths, open })
    await refresh()
  }
  const undelete = async (paths: string[], show?: string | null) => {
    await api.undelete(paths)
    setUndo(null)
    await refresh()
    if (show) open({ path: show }, 'tab')
  }
  useEffect(() => {
    if (!undo) return
    const t = setTimeout(() => setUndo(null), 10_000)
    return () => clearTimeout(t)
  }, [undo])

  const go = (dir: 'back' | 'forward') => {
    const p = activeTab(now.current.tabs)[dir].at(-1)
    if (p) open({ path: p }, dir)
  }

  const gone = async (id: number, path: string) => {
    const to = await api.movedTo(path).catch(() => null)
    if (now.current.tabs.list.find((t) => t.id === id)?.target?.path !== path) return
    if (to && to !== path) setTabs((s) => replaceIn(s, id, to))
    else setTabs((s) => closeTabs(s, [id], false))
  }

  const startExport = (scope: ExportScope) => {
    void saveAll()
    setOverlay({ kind: 'export', scope })
  }
  const changeSettings = (patch: Partial<S>) => {
    setSettings((s) => {
      const next = { ...s, ...patch }
      applyTheme(next)
      return next
    })
    pendingPatch.current = { ...pendingPatch.current, ...patch }
    clearTimeout(patchTimer.current)
    patchTimer.current = setTimeout(() => {
      const p = pendingPatch.current
      pendingPatch.current = {}
      void api.setSettings(p).catch(fail)
    }, 250)
  }
  const sortMenu = (e: React.MouseEvent) => {
    const r = e.currentTarget.getBoundingClientRect()
    const by = (fileSort: FileSort, label: string) => ({
      label,
      checked: settings.fileSort === fileSort,
      run: () => changeSettings({ fileSort }),
    })
    setSorting({
      x: r.left,
      y: r.bottom + 4,
      items: [
        by('name', 'Name, A to Z'),
        by('name-desc', 'Name, Z to A'),
        by('newest', 'Last changed, newest first'),
        by('oldest', 'Last changed, oldest first'),
        {
          label: 'Daily notes newest first',
          checked: settings.newestDaysFirst,
          run: () => changeSettings({ newestDaysFirst: !settings.newestDaysFirst }),
        },
      ],
    })
  }
  const lock = () => void api.lock().catch(fail)
  const toggleOutline = () => setWs((w) => ({ ...w, outline: !w.outline }))
  const toggleSidebar = () => setWs((w) => ({ ...w, sidebar: !w.sidebar }))

  const writing = !!target && isMarkdown(target.path)
  const focused = focus && writing
  const toggleFocus = () => {
    setFocus(!focused)
    note.current?.focus()
  }
  const capture = () => setOverlay({ kind: 'capture' })
  const tasks = () =>
    void saveAll()
      .then(() => setOverlay({ kind: 'tasks' }))
      .catch(fail)
  const toggleSearch = (search: SavedSearch) =>
    setWs((w) => {
      const others = w.savedSearches.filter((s) => searchKey(s) !== searchKey(search))
      return { ...w, savedSearches: others.length === w.savedSearches.length ? [search, ...others] : others }
    })
  const keys = useRef<(e: KeyboardEvent) => void>(() => {})
  keys.current = (e) => {
    const m = isMac ? e.metaKey : e.ctrlKey
    const k = e.key.toLowerCase()
    const run = (fn: () => void) => {
      e.preventDefault()
      e.stopPropagation()
      fn()
    }
    if (m && !e.altKey && !e.shiftKey) {
      if (k === 'l') return run(lock)
      if (document.querySelector('dialog[open]')) return
      if (k === 'p') return run(() => setOverlay({ kind: 'commands' }))
      if (k === 'o') return run(() => setOverlay({ kind: 'open' }))
      if (k === 'n')
        return run(() => void newNote(target && !dateOfDaily(daily, target.path) ? dirname(target.path) : ''))
      if (k === 't') return run(() => openDay(new Date()))
      if (k === ',') return run(() => setOverlay({ kind: 'settings', tab: 'appearance' }))
      if (k === '\\') return run(toggleSidebar)
      if (k === 'w') return run(() => shutTabs([tabs.active]))
      if (/^[1-9]$/.test(k)) {
        // 9 is the last one, however many there are.
        const t = k === '9' ? tabs.list.at(-1) : tabs.list[Number(k) - 1]
        return run(() => t && showTab(t.id))
      }
      if (k === 's')
        return run(
          () =>
            void saveAll()
              .then(() => (sync.state === 'off' ? undefined : api.syncNow()))
              .catch(() => {}),
        )
    }
    // A way back if custom CSS hides something important.
    if (m && e.altKey && k === ',')
      return run(
        () => void api.setSettings({ customCss: '' }).then(() => setOverlay({ kind: 'settings', tab: 'appearance' })),
      )
    if (document.querySelector('dialog[open]')) return
    if (m && !e.altKey && e.shiftKey && k === 'j') return run(capture)
    if (
      writing &&
      (e.key === 'F11' ||
        (focused && e.key === 'Escape' && !document.querySelector('.cm-tooltip-autocomplete, .cm-panel, .menu')))
    )
      return run(toggleFocus)
    if (m && e.shiftKey && k === 'f') return run(() => setOverlay({ kind: 'search', q: '' }))
    if (m && e.shiftKey && k === 'o') return run(toggleOutline)
    if (m && e.shiftKey && k === 't') return run(reopenTab)
    if (e.ctrlKey && k === 'tab') return run(() => showTab(stepTab(tabs, e.shiftKey ? -1 : 1)))
    if (e.ctrlKey && (k === 'pageup' || k === 'pagedown'))
      return run(() => showTab(stepTab(tabs, k === 'pageup' ? -1 : 1)))
    if (e.key === 'F2' && target && !(e.target as HTMLElement).closest('.tree'))
      return run(() => renameDialog(target.path, false))
    if (isMac ? m && k === '[' : e.altKey && e.key === 'ArrowLeft') return run(() => go('back'))
    if (isMac ? m && k === ']' : e.altKey && e.key === 'ArrowRight') return run(() => go('forward'))
  }
  useEffect(() => {
    const h = (e: KeyboardEvent) => keys.current(e)
    window.addEventListener('keydown', h, true)
    return () => window.removeEventListener('keydown', h, true)
  }, [])

  if (!ready) return error ? <p className="banner">{error}</p> : null

  const day = target && dateOfDaily(daily, target.path)
  const info = target && index.list.find((f) => f.path === target.path)
  const overlayClose = () => {
    setOverlay(null)
    setTimeout(
      () =>
        !document.querySelector('dialog[open]') && document.activeElement === document.body && note.current?.focus(),
    )
  }

  const statistics = (links = false) =>
    void saveAll()
      .then(() => setOverlay({ kind: 'statistics', links }))
      .catch(fail)
  const timeline = () =>
    void saveAll()
      .then(refresh)
      .then(() => setOverlay({ kind: 'timeline' }))
      .catch(fail)
  const marks = (path: string) => {
    const toggle = (key: 'favorites' | 'pinned') =>
      setWs((w) => ({ ...w, [key]: w[key].includes(path) ? w[key].filter((p) => p !== path) : [path, ...w[key]] }))
    return [
      {
        label: ws.favorites.includes(path) ? 'Remove from favorites' : 'Add to favorites',
        run: () => toggle('favorites'),
      },
      { label: ws.pinned.includes(path) ? 'Unpin note' : 'Pin note', run: () => toggle('pinned') },
    ]
  }
  const history = (path: string) =>
    void saveAll()
      .then(() => setOverlay({ kind: 'history', path }))
      .catch(fail)
  const paths = new Set(index.list.map((f) => f.path))
  const shortcuts = (key: 'favorites' | 'pinned') => {
    const items = ws[key].filter((p) => paths.has(p))
    if (!items.length) return null
    return (
      <details className="shortcuts" open>
        <summary>{key === 'pinned' ? 'Pinned' : 'Favorites'}</summary>
        <div>
          {items.map((path) => (
            <button
              key={path}
              title={path}
              aria-current={target?.path === path}
              onClick={(e) => open({ path }, wantsTab(e) ? 'tab' : 'push')}
              onAuxClick={(e) => e.button === 1 && open({ path }, 'tab')}
              onContextMenu={(e) => {
                e.preventDefault()
                setSorting({ x: e.clientX, y: e.clientY, items: marks(path) })
              }}
            >
              <Icon name={key === 'pinned' ? 'pin' : 'star'} />
              <span>{isMarkdown(path) ? titleOf(path) : basename(path)}</span>
              <small>{dirname(path)}</small>
            </button>
          ))}
        </div>
      </details>
    )
  }
  const commands = (): Command[] => {
    const all: Command[] = [
      { label: 'Open or create a note', shortcut: mod + 'O', run: () => setOverlay({ kind: 'open' }) },
      { label: 'New note', shortcut: mod + 'N', run: () => void newNote(target && !day ? dirname(target.path) : '') },
      { label: 'New folder', run: () => newFolder('') },
      { label: 'Today’s note', shortcut: mod + 'T', run: () => openDay(new Date()) },
      { label: 'Quick capture', shortcut: mod + 'Shift+J', run: capture },
      { label: 'Open tasks', run: tasks },
      { label: 'New note from template', run: () => setOverlay({ kind: 'templates' }) },
      { label: 'Journal statistics', run: () => statistics() },
      { label: 'Note connections', run: () => statistics(true) },
      { label: 'Journal timeline', run: timeline },
      { label: 'Search every note', shortcut: mod + 'Shift+F', run: () => setOverlay({ kind: 'search', q: '' }) },
      { label: 'Browse tags', run: () => setOverlay({ kind: 'tags' }) },
      { label: 'Toggle sidebar', shortcut: mod + '\\', run: toggleSidebar },
      { label: 'Toggle outline', shortcut: mod + 'Shift+O', run: toggleOutline },
      { label: 'New tab', run: newTab },
      { label: 'Close tab', shortcut: mod + 'W', run: () => shutTabs([tabs.active]) },
      { label: 'Reopen closed tab', shortcut: mod + 'Shift+T', run: reopenTab },
      { label: 'Settings', shortcut: mod + ',', run: () => setOverlay({ kind: 'settings', tab: 'appearance' }) },
      { label: 'Writing settings', run: () => setOverlay({ kind: 'settings', tab: 'writing' }) },
      { label: 'Daily note settings', run: () => setOverlay({ kind: 'settings', tab: 'daily' }) },
      { label: 'Sync settings', run: () => setOverlay({ kind: 'settings', tab: 'sync' }) },
      { label: 'Vault settings and backups', run: () => setOverlay({ kind: 'settings', tab: 'vault' }) },
      { label: 'Import folder', run: () => setOverlay({ kind: 'import' }) },
      { label: 'Export vault', run: () => startExport({ kind: 'vault' }) },
      { label: 'Open trash', run: () => setOverlay({ kind: 'trash' }) },
      { label: 'Find unused media', run: () => setOverlay({ kind: 'unused' }) },
      { label: 'Lock vault', shortcut: mod + 'L', run: lock },
    ]
    if (sync.state !== 'off')
      all.push({
        label: 'Sync now',
        run: () =>
          void saveAll()
            .then(() => api.syncNow())
            .catch(fail),
      })
    if (backup?.folder)
      all.push(
        { label: 'Restore from backup', run: () => setOverlay({ kind: 'recover' }) },
        {
          label: 'Back up now',
          run: () =>
            void saveAll()
              .then(() => api.backUpNow())
              .catch(fail),
        },
      )
    if (info)
      all.push(
        ...marks(info.path),
        { label: 'Earlier versions', run: () => history(info.path) },
        { label: 'Rename or move', shortcut: 'F2', run: () => renameDialog(info.path, false) },
        { label: 'Move to trash', run: () => void remove([{ path: info.path, folder: false }]) },
      )
    if (target && isMarkdown(target.path)) {
      if (info) all.push({ label: 'Export note', run: () => startExport({ kind: 'note', path: target.path }) })
      all.push(
        {
          label: focused ? 'Exit distraction-free writing' : 'Distraction-free writing',
          shortcut: 'F11',
          run: toggleFocus,
        },
        {
          label: typewriter ? 'Disable typewriter scrolling' : 'Enable typewriter scrolling',
          run: () => {
            setTypewriter(!typewriter)
            setFocus(true)
          },
        },
        { label: 'Fold everything', run: () => note.current?.fold(true) },
        { label: 'Unfold everything', run: () => note.current?.fold(false) },
        ...formatting.map(({ label, key }, i) => ({
          label,
          shortcut: key
            .replace('Mod-', mod)
            .replace('-', '+')
            .replace(/([+⌘])([a-z])$/, (s) => s.toUpperCase()),
          run: () => note.current?.format(i),
        })),
      )
    }
    return all
  }
  return (
    <div
      className={`shell ${ws.sidebar && !focused ? '' : 'collapsed'} ${focused ? 'focused' : ''} ${focused && typewriter ? 'typewriter' : ''}`}
      style={{ '--sidebar': `${ws.sidebarWidth}px` } as React.CSSProperties}
    >
      {ws.sidebar && !focused && (
        <aside>
          <header>
            <strong title={app.unlocked!.path}>{app.unlocked!.name}</strong>
            <IconButton icon="statistics" label="Statistics" onClick={() => statistics()} />
            <button className="lock" onClick={lock} title={`Lock the vault (${mod}L)`}>
              <Icon name="lock" />
              Lock
            </button>
          </header>
          <div className="journal-nav">
            <button className="today-button" onClick={() => openDay(new Date())} title={`${mod}T`}>
              Today’s note
            </button>
            <button onClick={timeline}>Timeline</button>
            <button onClick={tasks}>Tasks</button>
            <button title={`Quick capture (${mod}Shift+J)`} onClick={capture}>
              Capture
            </button>
          </div>
          <Calendar
            list={index.list}
            settings={{ ...settings, ...daily }}
            selected={day}
            today={today}
            onOpen={openDay}
          />
          {shortcuts('pinned')}
          {shortcuts('favorites')}
          {ws.savedSearches.length > 0 && (
            <details className="shortcuts" open>
              <summary>Saved searches</summary>
              <div>
                {ws.savedSearches.map((saved) => (
                  <button
                    key={searchKey(saved)}
                    title={searchLabel(saved)}
                    onClick={() => setOverlay({ kind: 'search', q: saved.q, saved })}
                  >
                    <Icon name="search" />
                    <span>{searchLabel(saved)}</span>
                  </button>
                ))}
              </div>
            </details>
          )}
          <section className="files">
            <header>
              <h2>Files</h2>
              <IconButton
                icon="search"
                label={`Search every note (${mod}Shift+F)`}
                onClick={() => setOverlay({ kind: 'search', q: '' })}
              />
              <IconButton icon="tag" label="Tags" onClick={() => setOverlay({ kind: 'tags' })} />
              <IconButton icon="note" label={`New note (${mod}N)`} onClick={() => void newNote('')} />
              <IconButton icon="folder" label="New folder" onClick={() => newFolder('')} />
              <IconButton icon="sort" label="Sort files" onClick={sortMenu} />
              <IconButton
                icon="collapse"
                label="Close all folders"
                disabled={!ws.expanded.length}
                onClick={() => setWs((w) => ({ ...w, expanded: [] }))}
              />
            </header>
            <Tree
              list={index.list}
              current={target?.path ?? null}
              expanded={ws.expanded}
              showHidden={ws.showHidden}
              sort={settings.fileSort}
              newestDaysFirst={settings.newestDaysFirst}
              daily={daily}
              trashed={trash.length}
              setExpanded={(expanded) => setWs((w) => ({ ...w, expanded }))}
              actions={{
                open: (path, tab) => open({ path }, tab ? 'tab' : 'push'),
                import: () => setOverlay({ kind: 'import' }),
                newNote: (f) => void newNote(f),
                newFolder,
                rename: renameDialog,
                remove: (items) => void remove(items),
                history,
                marks,
                export: (path, folder) => startExport({ kind: folder ? 'folder' : 'note', path }),
                move: (items, into) => void moveInto(items, into).catch(fail),
                moveDialog,
                openTrash: () => setOverlay({ kind: 'trash' }),
                useForDaily: (path) => void useForDaily(path).catch(fail),
              }}
            />
          </section>
          <footer>
            {settings.updates === null && (
              <div className="ask-updates">
                <p>Tell you about new versions? Graphite would ask GitHub once a day.</p>
                <button onClick={() => changeSettings({ updates: true })}>Yes</button>
                <button onClick={() => changeSettings({ updates: false })}>No</button>
              </div>
            )}
            {settings.updates && update?.newer && (
              <button
                className="sync update"
                title="See what’s new and download it, in your browser"
                onClick={() => void api.showUpdate().catch(fail)}
              >
                Graphite {update.newer} is out
              </button>
            )}
            {backup?.late && (
              <button
                className="sync error late"
                title={backup.error ?? ''}
                onClick={() => setOverlay({ kind: 'settings', tab: 'vault' })}
              >
                {backup.last ? `No backup since ${shortDate(backup.last)}` : 'Backups aren’t working'}
              </button>
            )}
            <button
              className={`sync ${sync.state}`}
              title={sync.error ?? (sync.state === 'off' ? 'Set up sync' : 'Sync now')}
              onClick={() =>
                sync.state === 'off' || sync.state === 'offline' || sync.state === 'error'
                  ? setOverlay({ kind: 'settings', tab: 'sync' })
                  : void api.syncNow().catch(() => {})
              }
            >
              {describeSync(sync)}
            </button>
            <IconButton
              icon="gear"
              label={`Settings (${mod},)`}
              onClick={() => setOverlay({ kind: 'settings', tab: 'appearance' })}
            />
          </footer>
          <Resizer width={ws.sidebarWidth} setWidth={(sidebarWidth) => setWs((w) => ({ ...w, sidebarWidth }))} />
        </aside>
      )}
      <main>
        {focused && (
          <button className="exit-focus" onClick={toggleFocus}>
            Exit focus · Esc
          </button>
        )}
        {tabs.list.length > 1 && (
          <TabBar
            tabs={tabs}
            onPick={showTab}
            onClose={shutTabs}
            onMove={(id, to) => setTabs((s) => moveTab(s, id, to))}
            onNew={newTab}
          />
        )}
        <header className="bar">
          <IconButton
            icon="sidebar"
            label={`${ws.sidebar ? 'Hide' : 'Show'} sidebar (${mod}\\)`}
            onClick={toggleSidebar}
          />
          <IconButton
            icon="left"
            label={isMac ? 'Back (⌘[)' : 'Back (Alt+Left)'}
            disabled={!back.length}
            onClick={() => go('back')}
          />
          <IconButton
            icon="right"
            label={isMac ? 'Forward (⌘])' : 'Forward (Alt+Right)'}
            disabled={!forward.length}
            onClick={() => go('forward')}
          />
          <IconButton
            icon="commands"
            label={`Command palette (${mod}P)`}
            onClick={() => setOverlay({ kind: 'commands' })}
          />
          <button className="where" onClick={() => setOverlay({ kind: 'open' })} title={`Open a note (${mod}O)`}>
            {target ? target.path : 'Open a note'}
          </button>
          {info && isMarkdown(info.path) && (
            <span className="count">
              {info.words.toLocaleString()} word{info.words === 1 ? '' : 's'}
            </span>
          )}
          {target && isMarkdown(target.path) && (
            <IconButton icon="outline" label={`Outline (${mod}Shift+O)`} pressed={ws.outline} onClick={toggleOutline} />
          )}
          {tabs.list.length === 1 && target && <IconButton icon="plus" label="New tab" onClick={newTab} />}
          {!ws.sidebar && <IconButton icon="lock" label={`Lock the vault (${mod}L)`} onClick={lock} />}
          {/* A day with nothing written has no file yet, so there's nothing to act on. */}
          {info && (
            <IconButton
              icon="more"
              label="Note actions"
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect()
                setMenu({ x: r.right - 180, y: r.bottom + 4 })
              }}
            />
          )}
        </header>
        {error && (
          <p className="banner" role="alert">
            {error}
            <IconButton icon="close" label="Dismiss" onClick={() => setError(null)} />
          </p>
        )}
        <div className="pages">
          {tabs.list.map(
            (t) =>
              t.target &&
              handles.current.has(t.id) && (
                <NoteView
                  key={t.id}
                  target={t.target}
                  active={t.id === tabs.active}
                  settings={settings}
                  index={index}
                  handle={handleOf(t.id)}
                  folds={ws.folds[t.target.path] ?? []}
                  typewriter={focused && typewriter}
                  outline={!focused && ws.outline && isMarkdown(t.target.path)}
                  onOutline={toggleOutline}
                  onThisDayFolded={ws.onThisDayFolded}
                  onFoldOnThisDay={() => setWs((w) => ({ ...w, onThisDayFolded: !w.onThisDayFolded }))}
                  onOpen={(x, tab) => open(x, tab ? 'tab' : 'push')}
                  onLink={followLink}
                  onTag={(q) => setOverlay({ kind: 'search', q })}
                  onRename={(p, to) => moveTo(p, false, checkName(to))}
                  onGone={(p) => void gone(t.id, p)}
                  onDay={(n) => day && openDay(new Date(day.getFullYear(), day.getMonth(), day.getDate() + n))}
                  onError={setError}
                />
              ),
          )}
          {!target && (
            <div className="blank">
              <button className="primary" onClick={() => openDay(new Date())}>
                Write today’s note
              </button>
              <button onClick={() => setOverlay({ kind: 'open' })}>Open a note</button>
            </div>
          )}
        </div>
      </main>
      {sorting && <ContextMenu at={sorting} items={sorting.items} onClose={() => setSorting(null)} />}
      {menu && target && (
        <ContextMenu
          at={menu}
          onClose={() => setMenu(null)}
          items={[
            ...marks(target.path),
            { label: 'Rename or move', run: () => renameDialog(target.path, false) },
            {
              label: 'Earlier versions',
              run: () => history(target.path),
            },
            ...(isMarkdown(target.path)
              ? [
                  { label: 'Fold everything', run: () => note.current?.fold(true) },
                  { label: 'Unfold everything', run: () => note.current?.fold(false) },
                  { label: 'Export…', run: () => startExport({ kind: 'note', path: target.path }) },
                ]
              : []),
            { label: 'Move to trash', run: () => void remove([{ path: target.path, folder: false }]) },
          ]}
        />
      )}
      {overlay?.kind === 'recover' && (
        <Recovery
          onClose={overlayClose}
          onRestore={(path) => {
            overlayClose()
            void refresh()
              .then(() => open({ path }, 'tab'))
              .catch(fail)
          }}
        />
      )}
      {overlay?.kind === 'commands' && <Commands commands={commands()} onClose={overlayClose} />}
      {overlay?.kind === 'statistics' && (
        <Statistics
          settings={settings}
          current={target?.path}
          startLinks={overlay.links}
          onClose={overlayClose}
          onOpen={(path, tab) => {
            overlayClose()
            open({ path }, tab ? 'tab' : 'push')
          }}
        />
      )}
      {overlay?.kind === 'tasks' && (
        <Tasks
          onClose={overlayClose}
          onOpen={(path, offset, tab) => {
            overlayClose()
            open({ path, offset }, tab ? 'tab' : 'push')
          }}
        />
      )}
      {(overlay?.kind === 'capture' || overlay?.kind === 'templates') && (
        <WritingDialog
          capture={overlay.kind === 'capture'}
          list={index.list}
          save={saveAll}
          onClose={overlayClose}
          onCapture={async (text) => {
            await refresh()
            const now = new Date()
            const path = dayPath(now)
            const initial = files.current.list.some((f) => f.path === path)
              ? ''
              : await startingText(path, now, settings)
            await api.appendCapture(path, initial, clockTime(now) + ' — ' + text)
          }}
          onCreated={(path) => {
            overlayClose()
            void refresh()
              .then(() => open({ path }))
              .catch(fail)
          }}
        />
      )}
      {overlay?.kind === 'timeline' && (
        <Timeline
          list={index.list}
          daily={daily}
          onClose={overlayClose}
          onOpen={(path, tab) => {
            overlayClose()
            open({ path }, tab ? 'tab' : 'push')
          }}
        />
      )}
      {overlay?.kind === 'open' && (
        <QuickOpen
          list={index.list}
          recent={ws.recent}
          onOpen={(path, tab) => open({ path }, tab ? 'tab' : 'push')}
          onCreate={(n, tab) => void createNamed(n, tab)}
          onClose={overlayClose}
        />
      )}
      {overlay?.kind === 'search' && (
        <Search
          save={saveAll}
          initial={overlay.q}
          saved={overlay.saved}
          searches={ws.savedSearches}
          toggle={toggleSearch}
          list={index.list}
          daily={daily}
          onOpen={(path, offset, tab) => open({ path, offset }, tab ? 'tab' : 'push')}
          onClose={overlayClose}
        />
      )}
      {overlay?.kind === 'history' && (
        <History
          path={overlay.path}
          onClose={overlayClose}
          onRestored={(path) => {
            setOverlay(null)
            open({ path })
          }}
        />
      )}
      {overlay?.kind === 'tags' && (
        <TagList save={saveAll} onPick={(q) => setOverlay({ kind: 'search', q })} onClose={overlayClose} />
      )}
      {overlay?.kind === 'trash' && (
        <Trash
          list={trash}
          syncing={sync.state !== 'off'}
          onRestore={(paths) => undelete(paths)}
          onClose={overlayClose}
        />
      )}
      {overlay?.kind === 'unused' && (
        <Unused
          list={index.list}
          save={saveAll}
          onTrash={(paths) => toTrash(paths.map((path) => ({ path, folder: false })))}
          onClose={overlayClose}
        />
      )}
      {undo && (
        <div className="toast" role="status">
          {undo.text}
          <button onClick={() => void undelete(undo.paths, undo.open).catch(fail)}>Undo</button>
        </div>
      )}
      {overlay?.kind === 'import' && <ImportDialog onClose={overlayClose} />}
      {overlay?.kind === 'export' && (
        <ExportDialog scope={overlay.scope} vault={app.unlocked!.name} onClose={overlayClose} />
      )}
      {overlay?.kind === 'settings' && (
        <Settings
          tab={overlay.tab}
          setTab={(tab) => setOverlay({ kind: 'settings', tab })}
          settings={settings}
          sync={sync}
          backup={backup}
          update={update}
          version={app.version}
          onClose={overlayClose}
          change={changeSettings}
          onDailyFormat={changeDailyFormat}
          onRecover={() => setOverlay({ kind: 'recover' })}
          onUnused={() => setOverlay({ kind: 'unused' })}
          onImport={() => setOverlay({ kind: 'import' })}
          onExport={() => startExport({ kind: 'vault' })}
          showHidden={ws.showHidden}
          setShowHidden={(showHidden) => setWs((w) => ({ ...w, showHidden }))}
        />
      )}
    </div>
  )

  function newFolder(parent: string) {
    void ask({
      title: 'New folder',
      label: 'Folder name',
      value: parent ? parent + '/' : '',
      confirm: 'Create folder',
      run: async (v) => {
        const path = checkName(v)
        if (under(path).length) throw new Error('That folder already exists.')
        await api.createNote(join(path, '.keep'), '')
        await refresh()
        setWs((w) => ({ ...w, expanded: [...new Set([...w.expanded, path, dirname(path)])].filter(Boolean) }))
      },
    })
  }
}

const pendingPatch = { current: {} as Partial<S> }
const patchTimer = { current: undefined as ReturnType<typeof setTimeout> | undefined }

function Resizer({ width, setWidth }: { width: number; setWidth: (n: number) => void }) {
  return (
    <div
      className="resizer"
      onPointerDown={(e) => {
        const start = e.clientX
        const el = e.currentTarget
        el.setPointerCapture(e.pointerId)
        el.onpointermove = (m) => setWidth(Math.round(Math.max(232, Math.min(440, width + m.clientX - start))))
        el.onpointerup = () => (el.onpointermove = null)
      }}
    />
  )
}
