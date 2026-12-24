import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { BrowserWindow, dialog, nativeImage, session as sessions } from 'electron'
import { asDocx } from '../core/docx.ts'
import type { Bundle, Files } from '../core/export.ts'
import { asItems, asJson, asMarkdown, asOnePage, asSite, asZip, dataUri, gather, mimeOf } from '../core/export.ts'
import { write7z } from '../core/sevenzip.ts'
import { writeAtomic } from '../core/store.ts'
import type { Vault } from '../core/vault.ts'
import type { Events } from '../shared/api.ts'
import type { ExportRequest } from '../shared/types.ts'

type Send = <K extends keyof Events>(name: K, value: Events[K]) => void

const EXT = {
  markdown: 'md',
  'markdown-zip': 'zip',
  html: 'html',
  pdf: 'pdf',
  docx: 'docx',
  json: 'json',
  '7z': '7z',
  backup: 'zip',
} as const
const safe = (s: string) => s.replace(/[\\/:*?"<>|]/g, '-')

/** Asks where to save, then builds the export in memory and writes only the finished files. */
export async function runExport(
  vault: Vault,
  req: ExportRequest,
  win: BrowserWindow,
  send: Send,
): Promise<{ count: number; path: string } | null> {
  const { scope, format } = req
  const backup = format === 'backup'
  const archive = format === '7z'
  if (archive && (req.password ?? '').length < 8) throw new Error('Use a password of at least 8 characters.')
  const bundle = backup ? null : await gather(vault, scope)
  const name = safe(bundle?.name ?? path.basename(vault.folder.root))
  const single = scope.kind === 'note'
  const title = backup ? 'Save encrypted backup' : archive ? 'Save encrypted archive' : 'Export without encryption'

  if (!single && (format === 'markdown' || format === 'html')) {
    const r = await dialog.showOpenDialog(win, { title, properties: ['openDirectory', 'createDirectory'] })
    if (r.canceled || !r.filePaths[0]) return null
    let root = path.join(r.filePaths[0], `${name} export`)
    for (let n = 2; existsSync(root); n++) root = path.join(r.filePaths[0], `${name} export ${n}`)
    const files = format === 'html' ? await asSite(bundle!) : await asMarkdown(bundle!, req.standardLinks)
    await writeAll(root, files, send)
    return { count: bundle!.docs.length, path: root }
  }

  const stamp = new Date().toLocaleDateString('sv')
  const r = await dialog.showSaveDialog(win, {
    title,
    defaultPath: `${name}${backup ? ` backup ${stamp}` : archive ? ` ${stamp}` : ''}.${EXT[format]}`,
    filters: [{ name: EXT[format].toUpperCase(), extensions: [EXT[format]] }],
  })
  if (r.canceled || !r.filePath) return null
  const file = path.extname(r.filePath) ? r.filePath : `${r.filePath}.${EXT[format]}`
  send('progress', { label: 'Exporting', done: 0, total: null })
  try {
    if (backup) {
      const files: Files = new Map()
      for (const f of await vault.folder.list())
        if (!/(^|\/)\.tmp-/.test(f.key)) files.set(f.key, await vault.folder.read(f.key))
      await writeAtomic(file, asZip(files, name))
      return { count: vault.paths().length, path: file }
    }
    if (archive) {
      const items = asItems(bundle!, vault, scope)
      await write7z(file, req.password!, items, (done) => {
        if (done % 20 === 0) send('progress', { label: 'Exporting', done, total: items.length })
      })
      return { count: bundle!.docs.length, path: file }
    }
    await writeAtomic(file, await build(bundle!, req))
    return { count: bundle!.docs.length, path: file }
  } finally {
    send('progress', null)
  }
}

async function build(b: Bundle, req: ExportRequest): Promise<Uint8Array | string> {
  switch (req.format) {
    case 'markdown':
      return (await asMarkdown(b, req.standardLinks)).get(b.docs[0]!.path)!
    case 'markdown-zip':
      return asZip(await asMarkdown(b, req.standardLinks), b.name)
    case 'html':
      return asOnePage(b, (p) => dataUri(b, p))
    case 'pdf':
      return asPdf(b)
    case 'json':
      return asJson(b)
    case 'docx':
      return asDocx(b, (data) => {
        const type = data[0] === 0x89 ? 'png' : data[0] === 0xff ? 'jpg' : null
        const size = type && nativeImage.createFromBuffer(Buffer.from(data)).getSize()
        return type && size?.width ? { ...size, type } : null
      })
    default:
      throw new Error('Unknown format.')
  }
}

async function writeAll(root: string, files: Files, send: Send) {
  let done = 0
  try {
    for (const [p, data] of files) {
      const to = path.join(root, ...p.split('/'))
      if (!to.startsWith(root + path.sep)) continue
      await writeAtomic(to, data)
      if (++done % 20 === 0) send('progress', { label: 'Exporting', done, total: files.size })
    }
  } finally {
    send('progress', null)
  }
}

/** Prints through a hidden window fed from memory, so no readable copy touches the disk on the way. */
async function asPdf(b: Bundle): Promise<Uint8Array> {
  const assets = path.join(__dirname, 'renderer', 'assets')
  const fonts = (await readdir(assets)).filter((f) => /^literata-latin(-ext)?-wght-(normal|italic).*\.woff2$/.test(f))
  // Fonts must be inline: Chromium won't load them from a made-up scheme.
  const faces = await Promise.all(
    fonts.map(
      async (f) =>
        `@font-face { font-family: Literata; font-weight: 200 900; font-style: ${f.includes('italic') ? 'italic' : 'normal'}; src: url(data:font/woff2;base64,${(await readFile(path.join(assets, f))).toString('base64')}); ${f.includes('-ext-') ? 'unicode-range: U+0100-02BA, U+1E00-1E9F, U+20A0-20AB;' : 'unicode-range: U+0000-00FF, U+2000-206F, U+2122;'} }`,
    ),
  )
  const byId = new Map<string, string>()
  const html = await asOnePage(
    b,
    async (p) => {
      const id = `p${byId.size}`
      byId.set(id, p)
      return `journal://export/picture/${id}`
    },
    `${faces.join('\n')}
    body { font: 11pt/1.55 Literata, serif; max-width: none; padding: 0; }
    section + section { margin: 0; break-before: page; } h1, h2, h3, h4 { break-after: avoid; } pre, img, tr { break-inside: avoid; } a { text-decoration: none; }`,
    true,
  )
  const ses = sessions.fromPartition('graphite-export')
  if (ses.protocol.isProtocolHandled('journal')) ses.protocol.unhandle('journal')
  ses.protocol.handle('journal', async (r) => {
    const [, kind, id] = new URL(r.url).pathname.split('/')
    if (!kind) return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } })
    const p = byId.get(id ?? '')
    return p
      ? new Response(new Uint8Array(await b.read(p)), { headers: { 'content-type': mimeOf(p) } })
      : new Response(null, { status: 404 })
  })
  ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !d.url.startsWith('journal:') }))
  const w = new BrowserWindow({ show: false, webPreferences: { session: ses, sandbox: true, javascript: false } })
  try {
    await w.loadURL('journal://export/')
    return await w.webContents.printToPDF({
      pageSize: Intl.DateTimeFormat().resolvedOptions().locale.endsWith('US') ? 'Letter' : 'A4',
      margins: { top: 0.9, bottom: 0.9, left: 0.9, right: 0.9 },
      printBackground: true,
      generateDocumentOutline: true,
      generateTaggedPDF: true,
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate:
        '<div style="width:100%;text-align:center;font-size:8pt;color:#59626a"><span class="pageNumber"></span></div>',
    })
  } finally {
    w.destroy()
    ses.protocol.unhandle('journal')
  }
}
