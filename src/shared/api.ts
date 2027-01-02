import type { SearchFilter } from './search.ts'
import type { TagInfo } from './tags.ts'
import type {
  AppState,
  Backlink,
  BackupStatus,
  DeletedInfo,
  DeviceInfo,
  ExportRequest,
  FileInfo,
  ImportResult,
  ObsidianVault,
  S3Config,
  SaveResult,
  SearchHit,
  Settings,
  StoredFile,
  SyncStatus,
  UnusedMedia,
  UpdateStatus,
  VersionInfo,
  Workspace,
} from './types.ts'

export interface FolderCheck {
  path: string
  kind: 'vault' | 'new'
}

/** Everything the window can ask the main process to do. */
export interface Api {
  state(): AppState
  suggestFolder(): string
  pickFolder(title: string): FolderCheck | null
  createVault(path: string, password: string): void
  unlock(path: string, password: string): void
  cloneVault(path: string, password: string, cfg: S3Config): void
  forgetVault(path: string): void
  lock(): void
  activity(): void

  list(): FileInfo[]
  readText(path: string): SaveResult
  readBytes(path: string): Uint8Array
  saveText(path: string, text: string, base: string | null): SaveResult
  createNote(path: string, text: string): string
  createUnique(path: string, text: string): string
  attach(name: string, data: Uint8Array): string
  rename(moves: [string, string][]): void
  remove(paths: string[]): void
  movedTo(path: string): string | null
  history(path: string): (VersionInfo & { deviceName: string })[]
  versionText(blob: string): string
  deleted(): DeletedInfo[]
  restore(path: string, blob: string): void
  undelete(paths: string[]): void
  /** Deletes files in the trash for good. */
  erase(paths: string[]): void
  appendCapture(path: string, initial: string, entry: string): void
  statistics(): import('./statistics.ts').NoteStats[]
  tasks(): import('./writing.ts').TaskGroup[]
  completeTask(path: string, blob: string, offset: number): void
  search(query: string, filter: SearchFilter): SearchHit[]
  tags(): TagInfo[]
  backlinks(path: string): Backlink[]
  /** Pictures and other media that no note uses. */
  unused(): UnusedMedia

  getSettings(): Settings
  setSettings(patch: Partial<Settings>): Settings
  getWorkspace(): Workspace
  setWorkspace(w: Workspace): void

  syncStatus(): SyncStatus
  syncNow(): void
  getSync(): (S3Config & { enabled: boolean }) | null
  connectSync(cfg: S3Config): void
  disconnectSync(): void
  devices(): DeviceInfo[]
  forgetDevice(id: string): void

  restoreVault(source: string, parent: string, password: string): void
  recoveryParent(): string | null
  listBackups(): { path: string; time: number }[]
  inspectBackup(source: string, password: string): string[]
  backupText(path: string): string
  recoverFile(path: string): string
  closeBackup(): void
  backupStatus(): BackupStatus
  /** Asks for a folder to keep daily backups in, and makes the first. */
  chooseBackups(): void
  backUpNow(): void
  stopBackups(): void

  changePassword(current: string, next: string): void
  /** Changes the password, and gives the vault a new master key. */
  replaceKey(current: string, next: string): void
  obsidianVaults(): ObsidianVault[]
  /** Imports one of obsidianVaults(), or asks for a folder. */
  importFolder(path?: string): ImportResult | null
  export(req: ExportRequest): { count: number; path: string } | null
  saveCopy(path: string): string | null
  storedFiles(): { root: string; files: StoredFile[]; outside: { path: string; what: string }[] }
  updateStatus(): UpdateStatus
  checkForUpdate(): UpdateStatus
  /** Opens the newer version's page in the browser. */
  showUpdate(): void
  openExternal(url: string): void
  flushed(): void
}

export interface Events {
  files: string[]
  sync: SyncStatus
  settings: Settings
  backup: BackupStatus
  update: UpdateStatus
  /** Save anything unsaved, then call flushed(). */
  flush: null
  progress: { label: string; done: number; total: number | null } | null
}

export type AsyncApi = {
  [K in keyof Api]: (...args: Parameters<Api[K]>) => Promise<Awaited<ReturnType<Api[K]>>>
}

export interface Bridge {
  call(name: string, args: unknown[]): Promise<{ ok: true; value: unknown } | { ok: false; error: string }>
  on(name: string, cb: (value: unknown) => void): () => void
}
