import type { Theme } from './themes.ts'

export interface Settings {
  theme: 'system' | 'light' | 'dark'
  lightTheme: string
  darkTheme: string
  /** Replaces the theme's accent colour when set. */
  accent: string
  customThemes: Theme[]
  customCss: string
  /** 'sans', 'serif', 'mono', or the name of an installed font. */
  font: string
  fontSize: number
  lineHeight: number
  lineWidth: number
  interfaceScale: number
  spellcheck: boolean
  autoLockMinutes: number
  lockOnSuspend: boolean
  dailyFolder: string
  /** Date codes as in Obsidian, such as YYYY-MM-DD. */
  dailyFormat: string
  dailyTemplate: string
  openDailyOnUnlock: boolean
  /** Lists what was written on the same date in earlier years under a daily note. */
  onThisDay: boolean
  weekStart: 0 | 1
  attachmentsFolder: string
  fileSort: FileSort
  /** Lists daily notes latest first, whatever fileSort says. */
  newestDaysFirst: boolean
  /** Whether to look for new versions of Graphite. Null until that's been answered. */
  updates: boolean | null
}

export const DEFAULT_SETTINGS: Settings = {
  theme: 'system',
  lightTheme: 'graphite-light',
  darkTheme: 'graphite-dark',
  accent: '',
  customThemes: [],
  customCss: '',
  font: 'sans',
  fontSize: 17,
  lineHeight: 1.62,
  lineWidth: 700,
  interfaceScale: 100,
  spellcheck: false,
  autoLockMinutes: 15,
  lockOnSuspend: true,
  dailyFolder: 'daily_notes',
  dailyFormat: 'YYYY-MM-DD',
  dailyTemplate: '',
  openDailyOnUnlock: false,
  onThisDay: true,
  weekStart: 0,
  attachmentsFolder: 'attachments',
  fileSort: 'name',
  newestDaysFirst: true,
  updates: null,
}

export interface Workspace {
  lastFile: string | null
  cursor: number
  scroll: number
  expanded: string[]
  sidebar: boolean
  sidebarWidth: number
  showHidden: boolean
  favorites: string[]
  savedSearches: import('./search.ts').SavedSearch[]
  pinned: string[]
  recent: string[]
  outline: boolean
  /** Whether “On this day” is folded up, in every daily note. */
  onThisDayFolded: boolean
  /** Open notes, in order. The active one is also in lastFile. */
  tabs: { path: string; cursor: number; scroll: number }[]
  /** What's folded in each note, as numbers standing for its headings and list items. */
  folds: Record<string, number[]>
}

export const DEFAULT_WORKSPACE: Workspace = {
  lastFile: null,
  cursor: 0,
  scroll: 0,
  expanded: [],
  sidebar: true,
  sidebarWidth: 272,
  showHidden: false,
  favorites: [],
  savedSearches: [],
  pinned: [],
  recent: [],
  outline: false,
  onThisDayFolded: false,
  tabs: [],
  folds: {},
}

export interface S3Config {
  endpoint: string
  region: string
  bucket: string
  prefix: string
  accessKeyId: string
  secretAccessKey: string
}

export type ExportScope = { kind: 'vault' } | { kind: 'folder' | 'note'; path: string }
export type ExportFormat = 'markdown' | 'markdown-zip' | 'html' | 'pdf' | 'docx' | 'json' | '7z' | 'backup'

export interface ExportRequest {
  scope: ExportScope
  format: ExportFormat
  /** Markdown only: turn [[links]] into [links](links.md). */
  standardLinks: boolean
  /** 7z only: the password for the archive. */
  password?: string
}

export interface ObsidianVault {
  path: string
  name: string
}

export interface ImportResult {
  added: number
  skipped: number
  /** Files that couldn't be read. */
  failed: string[]
  /** Obsidian's daily note folder, if it had one. */
  dailyFolder: string | null
  /** The daily note folder still in use, if there was already a journal in it. */
  keptFolder: string | null
  /** Its daily note name format, if this vault uses another or can't read it. */
  otherFormat: string | null
}

/** How the file list is ordered. Times are when a file last changed. */
export type FileSort = 'name' | 'name-desc' | 'newest' | 'oldest'

export interface FileInfo {
  path: string
  blob: string
  time: number
  size: number
  words: number
}

export interface UnusedMedia {
  files: FileInfo[]
  /** Notes that can't be read, so what they use isn't known. */
  unread: string[]
}

export interface VersionInfo {
  blob: string | null
  time: number
  device: string
  size: number
}

export interface DeletedInfo {
  path: string
  blob: string
  time: number
}

export interface UpdateStatus {
  /** The latest version, if it's newer than this one. */
  newer: string | null
  checked: number | null
}

export interface BackupStatus {
  /** Where backups go, or null if there are none. */
  folder: string | null
  last: number | null
  running: boolean
  error: string | null
  /** It's failed for so long that it's worth mentioning. */
  late: boolean
}

export interface SyncStatus {
  /** Offline is the connection's fault and fixes itself. An error needs someone to look. */
  state: 'off' | 'idle' | 'syncing' | 'offline' | 'error'
  pending: boolean
  lastSync: number | null
  progress: { done: number; total: number } | null
  error: string | null
}

export interface DeviceInfo {
  id: string
  name: string
  updated: number
  self: boolean
}

export interface VaultRef {
  path: string
  name: string
  exists: boolean
}

export interface StoredFile {
  path: string
  size: number
  what: string
}

export interface AppState {
  vaults: VaultRef[]
  unlocked: { path: string; name: string } | null
  platform: string
  version: string
  configPath: string
}

/** The most notes one search shows. */
export const SEARCH_LIMIT = 60

export interface SearchHit {
  path: string
  title: boolean
  matches: { line: number; text: string; from: number; to: number; offset: number }[]
}

export interface Backlink {
  path: string
  text: string
  offset: number
}

export interface SaveResult {
  blob: string
  text: string
}

export const SETTINGS_PATH = '.graphite/settings.json'
export const WORKSPACE_PATH = '.graphite/workspace.json'
export const SYNC_PATH = '.graphite/sync.json'
