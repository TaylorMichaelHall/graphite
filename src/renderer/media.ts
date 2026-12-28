import { basename, isPlayable, isVideo } from '../shared/paths.ts'
import { api } from './api.ts'
import { files } from './files.ts'

const MIME: Record<string, string> = {
  svg: 'image/svg+xml',
  jpg: 'image/jpeg',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  flac: 'audio/flac',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  '3gp': 'video/3gpp',
  // The same container under another name, which Chromium only plays as this.
  mov: 'video/mp4',
  m4v: 'video/mp4',
  mp4: 'video/mp4',
  mkv: 'video/x-matroska',
  webm: 'video/webm',
  ogv: 'video/ogg',
}
const infoOf = (path: string) => files.current.list.find((f) => f.path === path)

/** Pictures, sound and video decrypted for what's on screen. They exist only as in-memory blobs. */
export class Blobs {
  private urls = new Map<string, Promise<string | null>>()
  get(path: string): Promise<string | null> {
    const blob = infoOf(path)?.blob
    if (!blob) return Promise.resolve(null)
    let url = this.urls.get(blob)
    if (!url) {
      const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase()
      url = api.readBytes(path).then(
        (b) => URL.createObjectURL(new Blob([b as BlobPart], { type: MIME[ext] ?? `image/${ext}` })),
        () => null,
      )
      this.urls.set(blob, url)
    }
    return url
  }
  clear() {
    for (const u of this.urls.values()) void u.then((x) => x && URL.revokeObjectURL(x))
    this.urls.clear()
  }
}

/** Listening or watching counts as using the app, so it doesn't lock in the middle. */
let told = 0
const stillHere = () => {
  if (Date.now() - told < 10_000) return
  told = Date.now()
  void api.activity().catch(() => {})
}

function player(path: string, url: string, onFail: () => void): HTMLMediaElement {
  const el = document.createElement(isVideo(path) ? 'video' : 'audio')
  el.controls = true
  el.preload = 'metadata'
  el.setAttribute('controlslist', 'nodownload noremoteplayback')
  el.setAttribute('aria-label', basename(path))
  el.addEventListener('timeupdate', () => !el.paused && stillHere())
  // Recordings are often .webm without a picture.
  el.addEventListener(
    'loadedmetadata',
    () => el instanceof HTMLVideoElement && el.classList.toggle('sound', !el.videoHeight),
  )
  el.addEventListener('error', onFail)
  el.src = url
  return el
}

/** Larger files are only decrypted once someone asks for them. */
const AT_ONCE = 50e6

/** Players for sound and video. Each is kept when it's drawn again, so it plays on from where it was. */
export class Players {
  private made = new Map<string, HTMLMediaElement>()
  private closed = false
  constructor(private blobs: Blobs) {}

  /** Changes when the file does. Null if there's nothing to play. */
  version(path: string): string | null {
    return isPlayable(path) ? (infoOf(path)?.blob ?? null) : null
  }

  /** Fills `box` with a player. `onSize` is called when that changes its height. */
  show(box: HTMLElement, path: string, width = 0, onSize = () => {}) {
    const info = infoOf(path)
    const fail = (why: string) => {
      box.classList.add('missing')
      box.textContent = `${basename(path)} ${why}`
      onSize()
    }
    if (!info) return fail('isn’t there any more.')
    const put = (el: HTMLMediaElement) => {
      if (width && el instanceof HTMLVideoElement) el.width = width
      box.replaceChildren(el)
      onSize()
    }
    const old = this.made.get(info.blob)
    // One that's in the page and not playing may be another link's to the same file.
    if (old && !old.error && (!old.isConnected || !old.paused)) return put(old)
    const load = async (play: boolean) => {
      const url = await this.blobs.get(path)
      if (this.closed) return
      if (!url) return fail('can’t be read.')
      const el = player(path, url, () => box.contains(el) && fail('can’t be played here. Open it to save a copy.'))
      el.addEventListener('loadedmetadata', onSize)
      if (old) el.currentTime = old.currentTime
      this.made.set(info.blob, el)
      put(el)
      if (play) void el.play().catch(() => {})
    }
    if (old || info.size <= AT_ONCE) return void load(false)
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = `Play ${basename(path)} (${Math.round(info.size / 1e6)} MB)`
    button.onclick = () => {
      button.disabled = true
      void load(true)
    }
    box.replaceChildren(button)
  }

  clear() {
    this.closed = true
    for (const el of this.made.values()) {
      el.pause()
      el.removeAttribute('src')
      el.load()
    }
    this.made.clear()
  }
}
