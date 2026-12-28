import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist'
import { getDocument, PDFWorker, TextLayer, VerbosityLevel } from 'pdfjs-dist'
import Worker from 'pdfjs-dist/build/pdf.worker.min.mjs?worker'
import { useEffect, useRef, useState } from 'react'
import { basename } from '../shared/paths.ts'
import { api } from './api.ts'

// What some PDFs need to be drawn: common fonts they leave out, Asian character
// tables, and decoders for scans. They're part of the app, each loaded when a
// PDF asks for it, since the window isn't allowed to fetch anything.
const DATA = Object.fromEntries(
  Object.entries({
    ...import.meta.glob<string>('../../node_modules/pdfjs-dist/standard_fonts/*.{pfb,ttf}', {
      query: '?url&inline',
      import: 'default',
    }),
    ...import.meta.glob<string>('../../node_modules/pdfjs-dist/cmaps/*.bcmap', {
      query: '?url&inline',
      import: 'default',
    }),
    ...import.meta.glob<string>('../../node_modules/pdfjs-dist/wasm/{jbig2,openjpeg,qcms_bg}.wasm', {
      query: '?url&inline',
      import: 'default',
    }),
  }).map(([p, load]) => [basename(p), load]),
)
class BuiltIn {
  async fetch({ filename }: { filename: string }) {
    const load = DATA[filename]
    if (!load) throw new Error(`${filename} isn’t included.`)
    const url = await load()
    return Uint8Array.from(atob(url.slice(url.indexOf(',') + 1)), (c) => c.charCodeAt(0))
  }
}

const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3]
/** Browsers give up on canvases much larger than this. */
const MAX_PIXELS = 16e6

/** A PDF, one page under the other. Scripts and forms in it do nothing. */
export default function Pdf({ path }: { path: string }) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null)
  /** Page 1's shape, which the others have until they're drawn. */
  const [shape, setShape] = useState({ width: 1, height: 1.4 })
  const [error, setError] = useState('')
  const [zoom, setZoom] = useState(1)
  const [width, setWidth] = useState(0)
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let live = true
    const port = new Worker()
    const worker = PDFWorker.create({ port, verbosity: VerbosityLevel.ERRORS })
    void (async () => {
      const data = await api.readBytes(path)
      const d = await getDocument({
        data,
        worker,
        verbosity: VerbosityLevel.ERRORS,
        BinaryDataFactory: BuiltIn,
        cMapUrl: 'cmaps/',
        standardFontDataUrl: 'fonts/',
        wasmUrl: 'wasm/',
        useWorkerFetch: false,
        disableWorkerRendering: true,
      } as Parameters<typeof getDocument>[0]).promise
      const first = (await d.getPage(1)).getViewport({ scale: 1 })
      if (!live) return
      setShape(first)
      setDoc(d)
    })().catch((e) => {
      if (live)
        setError(
          e?.name === 'PasswordException'
            ? 'This PDF has a password of its own. Save a copy to open it in another app.'
            : 'This PDF can’t be shown. It may be damaged.',
        )
    })
    return () => {
      live = false
      worker.destroy()
      port.terminate()
    }
  }, [path])

  useEffect(() => {
    const el = box.current
    if (!el) return
    const o = new ResizeObserver(() => setWidth(el.clientWidth))
    o.observe(el)
    return () => o.disconnect()
  }, [])

  const at = ZOOMS.indexOf(zoom)
  return (
    <div className="pdf">
      {doc && (
        <div className="pdf-bar">
          <span>{doc.numPages === 1 ? '1 page' : `${doc.numPages} pages`}</span>
          <button disabled={at === 0} aria-label="Zoom out" onClick={() => setZoom(ZOOMS[at - 1]!)}>
            −
          </button>
          <button title="Fit the width" onClick={() => setZoom(1)}>
            {Math.round(zoom * 100)}%
          </button>
          <button disabled={at === ZOOMS.length - 1} aria-label="Zoom in" onClick={() => setZoom(ZOOMS[at + 1]!)}>
            +
          </button>
        </div>
      )}
      {error && <p>{error}</p>}
      <div className="pdf-pages" ref={box}>
        {doc &&
          width > 0 &&
          Array.from({ length: doc.numPages }, (_, i) => (
            <Page key={i} doc={doc} n={i + 1} shape={shape} width={Math.round(width * zoom)} />
          ))}
      </div>
    </div>
  )
}

function Page({
  doc,
  n,
  shape,
  width,
}: {
  doc: PDFDocumentProxy
  n: number
  shape: { width: number; height: number }
  width: number
}) {
  const el = useRef<HTMLDivElement>(null)
  const [near, setNear] = useState(false)
  const [page, setPage] = useState<PDFPageProxy | null>(null)
  const own = page?.getViewport({ scale: 1 }) ?? shape
  const height = Math.round((width * own.height) / own.width)

  // Pages far from view are blank, so a long PDF doesn't fill the memory.
  useEffect(() => {
    const o = new IntersectionObserver(([e]) => setNear(e!.isIntersecting), {
      root: el.current!.closest('.note, .picture-preview'),
      rootMargin: '1000px 0px',
    })
    o.observe(el.current!)
    return () => o.disconnect()
  }, [])

  useEffect(() => {
    if (!near) return
    let live = true
    let task: RenderTask | null = null
    let words: TextLayer | null = null
    const canvas = document.createElement('canvas')
    const text = document.createElement('div')
    text.className = 'pdf-text'
    void (async () => {
      const p = await doc.getPage(n)
      if (!live) return
      setPage(p)
      const viewport = p.getViewport({ scale: width / p.getViewport({ scale: 1 }).width })
      const sharp = Math.min(devicePixelRatio, Math.sqrt(MAX_PIXELS / (viewport.width * viewport.height)))
      canvas.width = Math.floor(viewport.width * sharp)
      canvas.height = Math.floor(viewport.height * sharp)
      task = p.render({ canvas, viewport, transform: [sharp, 0, 0, sharp, 0, 0] })
      await task.promise
      if (!live) return
      // What was drawn at another size stays until now, so zooming doesn't flash.
      text.style.setProperty('--total-scale-factor', String(viewport.scale))
      el.current!.replaceChildren(canvas, text)
      words = new TextLayer({ textContentSource: p.streamTextContent(), container: text, viewport })
      await words.render()
    })().catch((e) => {
      if (live) console.warn(`Page ${n} can’t be drawn:`, e)
    })
    return () => {
      live = false
      task?.cancel()
      words?.cancel()
    }
  }, [doc, n, width, near])
  useEffect(() => {
    if (!near) el.current!.replaceChildren()
  }, [near])

  return <div className="pdf-page" ref={el} role="group" aria-label={`Page ${n}`} style={{ width, height }} />
}
