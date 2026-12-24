import { useCallback, useEffect, useRef, useState } from 'react'
import type { DailyNames } from '../shared/daily.ts'
import { cleanFolder, dailyFiles, dailyPath, dateOfDaily, dayNamed, isoDate, planFormat } from '../shared/daily.ts'
import type { Item } from '../shared/moves.ts'
import { filesIn, outermost, planMove } from '../shared/moves.ts'
import { basename, checkName, dirname, isMarkdown, join, titleOf } from '../shared/paths.ts'
import type {
  AppState,
  DeletedInfo,
  ExportScope,
  FileSort,
  Settings as S,
  SyncStatus,
  Workspace,
} from '../shared/types.ts'
import { api, on } from './api.ts'
import { applyTheme } from './appearance.ts'
import { Calendar } from './Calendar.tsx'
import { ExportDialog } from './Export.tsx'
import type { Files } from './files.ts'
import { files } from './files.ts'
import { History } from './History.tsx'
import { ImportDialog } from './Import.tsx'
import type { NoteHandle, Target } from './NoteView.tsx'
import { NoteView } from './NoteView.tsx'
import { QuickOpen, Search, Tags } from './Palette.tsx'
import type { Tab } from './Settings.tsx'
import { describeSync, Settings } from './Settings.tsx'
import { Trash } from './Trash.tsx'
import { Tree } from './Tree.tsx'
import type { MenuItem } from './ui.tsx'
import { ask, ContextMenu, Icon, IconButton, isMac, mod } from './ui.tsx'

type Overlay =
  | { kind: 'open' }
  | { kind: 'search'; q: string }
  | { kind: 'settings'; tab: Tab }
  | { kind: 'history'; path: string }
  | { kind: 'export'; scope: ExportScope }
  | { kind: 'import' }
  | { kind: 'trash' }
  | { kind: 'tags' }
  | null

export function Shell({ app }: { app: AppState }) {
  const [ready, setReady] = useState(false)
  const [index, setIndex] = useState<Files>(files.current)
  const [settings, setSettings] = useState<S>(null!)
  const [ws, setWs] = useState<Workspace>(null!)
  const [sync, setSync] = useState<SyncStatus>({
    state: 'off',
    pending: false,
    lastSync: null,
    progress: null,
    error: null,
  })
  const [target, setTarget] = useState<Target | null>(null)
  const [overlay, setOverlay] = useState<Overlay>(null)
  const [error, setError] = useState<string | null>(null)
  const [trash, setTrash] = useState<DeletedInfo[]>([])
  /** What was just deleted, and the note that was open, for a few seconds. */
  const [undo, setUndo] = useState<{ text: string; paths: string[]; open: string | null } | null>(null)
  const [today, setToday] = useState(() => new Date())
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  const [sorting, setSorting] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null)
  const [stacks, setStacks] = useState<{ back: string[]; forward: string[] }>({ back: [], forward: [] })
  const note = useRef<NoteHandle | null>(null)
  const now = useRef({ target, ws, settings, stacks })
  now.current = { target, ws, settings, stacks }
  const savedWs = useRef('')

  const fail = useCallback((e: unknown) => setError((e as Error).message), [])
  const refresh = useCallback(async () => {
    const [list, deleted] = await Promise.all([api.list(), api.deleted()])
    setIndex(files.set(list))
    setTrash(deleted)
  }, [])
  const daily = { dailyFolder: cleanFolder(settings?.dailyFolder ?? ''), dailyFormat: settings?.dailyFormat ?? '' }

  // ---- workspace: where you were, kept in the vault so it follows you

  /** What's folded in each note, as things are now in the open one. */
  const withFolds = (saved: Workspace['folds']) => {
    const path = now.current.target?.path
    if (!path || !note.current) return saved
    const { [path]: _, ...rest } = saved
    const mine = note.current.folds()
    return mine.length ? { ...rest, [path]: mine } : rest
  }

  const saveWorkspace = useCallback(async () => {
    const { ws, target } = now.current
    if (!ws) return
    const at = note.current?.position()
    const exists = new Set(files.current.list.map((f) => f.path))
    const folds = Object.fromEntries(Object.entries(withFolds(ws.folds)).filter(([p]) => exists.has(p)))
    const next = { ...ws, folds, lastFile: target?.path ?? null, cursor: at?.cursor ?? 0, scroll: at?.scroll ?? 0 }
    const json = JSON.stringify(next)
    if (json === savedWs.current) return
    savedWs.current = json
    await api.setWorkspace(next)
  }, [])

  useEffect(() => {
    if (!ready) return
    const t = setTimeout(() => void saveWorkspace().catch(() => {}), 2000)
    return () => clearTimeout(t)
  }, [ws, target?.path, ready])

  /** A day's note wherever it's filed, or where it will go once written. */
  const dayPath = (d: Date, n: DailyNames = now.current.settings) =>
    dailyFiles(
      files.current.list.map((f) => f.path),
      n,
    ).get(isoDate(d)) ?? dailyPath(n, d)

  const open = useCallback((t: Target, how: 'push' | 'replace' | 'rename' | 'back' | 'forward' = 'push') => {
    const { target: cur } = now.current
    setError(null)
    if (how !== 'rename' && !files.current.list.some((f) => f.path === t.path)) {
      // Not written yet, or it's been filed somewhere else since.
      const day = dateOfDaily(now.current.settings, t.path)
      if (day) t = { ...t, path: dayPath(day) }
    }
    if (cur && cur.path !== t.path) {
      setStacks((s) =>
        how === 'push'
          ? { back: [...s.back, cur.path].slice(-100), forward: [] }
          : how === 'back'
            ? { back: s.back.slice(0, -1), forward: [...s.forward, cur.path] }
            : how === 'forward'
              ? { back: [...s.back, cur.path], forward: s.forward.slice(0, -1) }
              : s,
      )
    }
    const folds = how === 'rename' ? null : withFolds(now.current.ws?.folds ?? {})
    setTarget({ ...t, id: cur && (cur.path === t.path || how === 'rename') ? cur.id : ++nextId })
    setWs((w) => {
      const dirs = t.path
        .split('/')
        .slice(0, -1)
        .map((_, i, a) => a.slice(0, i + 1).join('/'))
      return {
        ...w,
        folds: folds ?? w.folds,
        recent: [t.path, ...w.recent.filter((p) => p !== t.path)].slice(0, 30),
        expanded: [...new Set([...w.expanded, ...dirs])],
      }
    })
  }, [])

  const openDay = useCallback((d: Date) => open({ path: dayPath(d) }), [])

  useEffect(() => {
    void (async () => {
      const [s, w] = await Promise.all([api.getSettings(), api.getWorkspace()])
      applyTheme(s)
      await refresh()
      setSettings(s)
      setWs(w)
      savedWs.current = JSON.stringify(w)
      now.current.settings = s
      if (s.openDailyOnUnlock || !w.lastFile) openDay(new Date())
      else open({ path: w.lastFile, offset: w.cursor, scroll: w.scroll })
      setSync(await api.syncStatus())
      setReady(true)
    })().catch(fail)

    let timer: ReturnType<typeof setTimeout> | undefined
    const offs = [
      on('files', () => {
        clearTimeout(timer)
        timer = setTimeout(() => void refresh().catch(() => {}), 60)
      }),
      on('sync', setSync),
      on('settings', (saved) => {
        const s = { ...saved, ...pendingPatch.current }
        setSettings(s)
        applyTheme(s)
      }),
      on('flush', async () => {
        try {
          await note.current?.save()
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

  const saveNote = useCallback(async () => note.current?.save(), [])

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
    const blur = () => void note.current?.save()
    window.addEventListener('blur', blur)
    return () => {
      for (const e of events) window.removeEventListener(e, ping)
      window.removeEventListener('blur', blur)
    }
  }, [])

  // ---- actions

  const newNote = async (folder: string) => {
    try {
      const path = await api.createUnique(join(folder, 'Untitled.md'), '')
      await refresh()
      open({ path, naming: true })
    } catch (e) {
      fail(e)
    }
  }
  const createNamed = async (name: string) => {
    try {
      const path = checkName(name.replace(/\.md$/i, '')) + '.md'
      const day = dayNamed(daily, path.slice(0, -3)) ?? dateOfDaily(daily, path)
      if (day) return openDay(day)
      await api.createNote(path, '')
      await refresh()
      open({ path })
    } catch (e) {
      fail(e)
    }
  }
  const followLink = (t: string, heading: string) => {
    if (!t) return target && open({ path: target.path, heading })
    const path = files.current.resolver.resolve(t)
    if (path) open({ path, heading: heading || undefined })
    else void createNamed(t)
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
    const openPath = now.current.target?.path
    if (note.current && openPath && map.has(openPath))
      await note.current.move(map.get(openPath)!, () => api.rename(moves))
    else {
      await note.current?.save()
      await api.rename(moves)
    }
    await refresh()
    const fix = (p: string) => map.get(p) ?? p
    setStacks((s) => ({ back: s.back.map(fix), forward: s.forward.map(fix) }))
    setWs((w) => ({
      ...w,
      recent: w.recent.map(fix),
      folds: Object.fromEntries(Object.entries(w.folds).map(([p, k]) => [fix(p), k])),
    }))
    const cur = now.current.target
    if (cur && map.has(cur.path)) open({ path: map.get(cur.path)! }, 'rename')
  }

  const useForDaily = async (dailyFolder: string) => {
    const cur = now.current.target
    const day = cur && dateOfDaily(daily, cur.path)
    await note.current?.save()
    await refresh()
    setSettings(await api.setSettings({ dailyFolder }))
    // A day with nothing written yet belongs in the new folder.
    if (day && !files.current.list.some((f) => f.path === cur.path))
      open({ path: dayPath(day, { ...daily, dailyFolder }) }, 'replace')
  }

  /** Changes how daily notes are named, taking the existing ones along so the calendar still finds them. */
  const changeDailyFormat = async (dailyFormat: string) => {
    if (dailyFormat === daily.dailyFormat) return
    const next = { ...daily, dailyFormat }
    await note.current?.save()
    const list = await api.list()
    const { moves, blocked } = planFormat(
      list.map((f) => f.path),
      daily,
      dailyFormat,
    )
    const apply = async () => {
      const cur = now.current.target
      const day = cur && dateOfDaily(daily, cur.path)
      if (moves.length) await applyMoves(moves)
      setSettings(await api.setSettings({ dailyFormat }))
      // A day with nothing written yet has no file to rename, so just reopen it.
      if (day && !list.some((f) => f.path === cur.path)) open({ path: dailyPath(next, day) }, 'replace')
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
  const remove = async (items: Item[]) => {
    const paths = filesIn(
      index.list.map((f) => f.path),
      items,
    )
    if (!paths.length) return
    const { path } = items[0]!
    const name = isMarkdown(path) ? titleOf(path) : basename(path)
    try {
      await note.current?.save()
      await api.remove(paths)
      const open = target && paths.includes(target.path) ? target.path : null
      if (open) setTarget(null)
      setUndo({ text: `Moved ${items.length > 1 ? `${items.length} items` : name} to the trash`, paths, open })
      await refresh()
    } catch (e) {
      fail(e)
    }
  }
  const undelete = async (paths: string[], show?: string | null) => {
    await api.undelete(paths)
    setUndo(null)
    await refresh()
    if (show) open({ path: show })
  }
  useEffect(() => {
    if (!undo) return
    const t = setTimeout(() => setUndo(null), 10_000)
    return () => clearTimeout(t)
  }, [undo])

  const go = (dir: 'back' | 'forward') => {
    const p = now.current.stacks[dir].at(-1)
    if (p) open({ path: p }, dir)
  }

  const gone = async (path: string) => {
    const to = await api.movedTo(path).catch(() => null)
    if (now.current.target?.path !== path) return
    if (to && to !== path) open({ path: to }, 'replace')
    else setTarget(null)
  }

  const startExport = (scope: ExportScope) => {
    void note.current?.save()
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
      if (k === 'o' || k === 'p') return run(() => setOverlay({ kind: 'open' }))
      if (k === 'n')
        return run(() => void newNote(target && !dateOfDaily(daily, target.path) ? dirname(target.path) : ''))
      if (k === 't') return run(() => openDay(new Date()))
      if (k === ',') return run(() => setOverlay({ kind: 'settings', tab: 'appearance' }))
      if (k === '\\') return run(toggleSidebar)
      if (k === 's')
        return run(
          () =>
            void note.current
              ?.save()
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
    if (m && e.shiftKey && k === 'f') return run(() => setOverlay({ kind: 'search', q: '' }))
    if (m && e.shiftKey && k === 'o') return run(toggleOutline)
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

  return (
    <div
      className={`shell ${ws.sidebar ? '' : 'collapsed'}`}
      style={{ '--sidebar': `${ws.sidebarWidth}px` } as React.CSSProperties}
    >
      {ws.sidebar && (
        <aside>
          <header>
            <strong title={app.unlocked!.path}>{app.unlocked!.name}</strong>
            <button className="lock" onClick={lock} title={`Lock the vault (${mod}L)`}>
              <Icon name="lock" />
              Lock
            </button>
          </header>
          <button className="today-button" onClick={() => openDay(new Date())} title={`${mod}T`}>
            Today’s note
          </button>
          <Calendar
            list={index.list}
            settings={{ ...settings, ...daily }}
            selected={day}
            today={today}
            onOpen={openDay}
          />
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
                open: (path) => open({ path }),
                import: () => setOverlay({ kind: 'import' }),
                newNote: (f) => void newNote(f),
                newFolder,
                rename: renameDialog,
                remove: (items) => void remove(items),
                history: (path) => setOverlay({ kind: 'history', path }),
                export: (path, folder) => startExport({ kind: folder ? 'folder' : 'note', path }),
                move: (items, into) => void moveInto(items, into).catch(fail),
                moveDialog,
                openTrash: () => setOverlay({ kind: 'trash' }),
                useForDaily: (path) => void useForDaily(path).catch(fail),
              }}
            />
          </section>
          <footer>
            <button
              className={`sync ${sync.state}`}
              title={sync.error ?? (sync.state === 'off' ? 'Set up sync' : 'Sync now')}
              onClick={() =>
                sync.state === 'off' || sync.state === 'error'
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
        <header className="bar">
          <IconButton
            icon="sidebar"
            label={`${ws.sidebar ? 'Hide' : 'Show'} sidebar (${mod}\\)`}
            onClick={toggleSidebar}
          />
          <IconButton
            icon="left"
            label={isMac ? 'Back (⌘[)' : 'Back (Alt+Left)'}
            disabled={!stacks.back.length}
            onClick={() => go('back')}
          />
          <IconButton
            icon="right"
            label={isMac ? 'Forward (⌘])' : 'Forward (Alt+Right)'}
            disabled={!stacks.forward.length}
            onClick={() => go('forward')}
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
        {target ? (
          <NoteView
            target={target}
            settings={settings}
            index={index}
            handle={note}
            folds={ws.folds[target.path] ?? []}
            outline={ws.outline && isMarkdown(target.path)}
            onOutline={toggleOutline}
            onOpen={open}
            onLink={followLink}
            onTag={(q) => setOverlay({ kind: 'search', q })}
            onRename={(p, to) => moveTo(p, false, checkName(to))}
            onGone={(p) => void gone(p)}
            onDay={(n) => day && openDay(new Date(day.getFullYear(), day.getMonth(), day.getDate() + n))}
            onError={setError}
          />
        ) : (
          <div className="blank">
            <button className="primary" onClick={() => openDay(new Date())}>
              Write today’s note
            </button>
            <button onClick={() => setOverlay({ kind: 'open' })}>Open a note</button>
          </div>
        )}
      </main>
      {sorting && <ContextMenu at={sorting} items={sorting.items} onClose={() => setSorting(null)} />}
      {menu && target && (
        <ContextMenu
          at={menu}
          onClose={() => setMenu(null)}
          items={[
            { label: 'Rename or move', run: () => renameDialog(target.path, false) },
            {
              label: 'Earlier versions',
              run: () => void note.current?.save().then(() => setOverlay({ kind: 'history', path: target.path })),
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
      {overlay?.kind === 'open' && (
        <QuickOpen
          list={index.list}
          recent={ws.recent}
          onOpen={(path) => open({ path })}
          onCreate={(n) => void createNamed(n)}
          onClose={overlayClose}
        />
      )}
      {overlay?.kind === 'search' && (
        <Search
          save={saveNote}
          initial={overlay.q}
          list={index.list}
          daily={daily}
          onOpen={(path, offset) => open({ path, offset })}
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
        <Tags save={saveNote} onPick={(q) => setOverlay({ kind: 'search', q })} onClose={overlayClose} />
      )}
      {overlay?.kind === 'trash' && (
        <Trash
          list={trash}
          syncing={sync.state !== 'off'}
          onRestore={(paths) => undelete(paths)}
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
          version={app.version}
          onClose={overlayClose}
          change={changeSettings}
          onDailyFormat={changeDailyFormat}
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

let nextId = 0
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
