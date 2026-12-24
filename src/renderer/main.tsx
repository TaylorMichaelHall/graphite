import '@fontsource-variable/atkinson-hyperlegible-next/wght.css'
import '@fontsource-variable/atkinson-hyperlegible-next/wght-italic.css'
import '@fontsource-variable/atkinson-hyperlegible-mono/wght.css'
import '@fontsource-variable/literata/wght.css'
import '@fontsource-variable/literata/wght-italic.css'
import './styles.css'
import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { AppState } from '../shared/types.ts'
import { DEFAULT_SETTINGS } from '../shared/types.ts'
import { api } from './api.ts'
import { applyTheme } from './appearance.ts'
import { Shell } from './Shell.tsx'
import { Dialogs } from './ui.tsx'
import { Welcome } from './Welcome.tsx'

function App() {
  const [state, setState] = useState<AppState | null>(null)
  const load = () => void api.state().then(setState)
  useEffect(load, [])
  if (!state) return null
  return (
    <>
      {state.unlocked ? <Shell app={state} /> : <Welcome state={state} reload={load} onOpen={load} />}
      <Dialogs />
    </>
  )
}

// Files dropped outside the editor shouldn't do anything.
for (const e of ['dragover', 'drop'] as const) window.addEventListener(e, (x) => x.preventDefault())
// The lock screen can't read the vault's settings, so it follows the system.
applyTheme(DEFAULT_SETTINGS)
createRoot(document.getElementById('root')!).render(<App />)
