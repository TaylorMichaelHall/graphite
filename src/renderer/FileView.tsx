import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { basename, isImage, isPdf, isPlayable } from '../shared/paths.ts'
import { Blobs, Players } from './media.ts'

const Pdf = lazy(() => import('./Pdf.tsx'))

/** Whether FileView can do anything with a file. */
export const canShow = (path: string) => isImage(path) || isPlayable(path) || isPdf(path)

/** A picture, recording, video or PDF from the vault. */
export function FileView({ path, onGone }: { path: string; onGone?: () => void }) {
  if (isPdf(path))
    return (
      <Suspense>
        <Pdf path={path} />
      </Suspense>
    )
  return isPlayable(path) ? <Player path={path} /> : <Picture path={path} onGone={onGone} />
}

function Picture({ path, onGone }: { path: string; onGone?: () => void }) {
  const [url, setUrl] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let live = true
    const blobs = new Blobs()
    void blobs.get(path).then((u) => {
      if (!live) return
      if (u) setUrl(u)
      else if (onGone) onGone()
      else setFailed(true)
    })
    return () => {
      live = false
      blobs.clear()
    }
  }, [path])
  if (failed) return <p>This picture can’t be shown.</p>
  return url && <img src={url} alt={basename(path)} onError={() => setFailed(true)} />
}

function Player({ path }: { path: string }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const blobs = new Blobs()
    const players = new Players(blobs)
    players.show(box.current!, path)
    return () => {
      players.clear()
      blobs.clear()
    }
  }, [path])
  return <div className="player" ref={box} />
}
