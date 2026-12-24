import { pickTheme, themeVars } from '../shared/themes.ts'
import type { Settings } from '../shared/types.ts'

const FAMILIES: Record<string, string> = { sans: 'var(--ui)', serif: "'Literata Variable', serif", mono: 'var(--mono)' }
const systemDark = matchMedia('(prefers-color-scheme: dark)')
let current: Settings | null = null

/** Applies every appearance setting to the page. */
export function applyTheme(s: Settings) {
  current = s
  const root = document.documentElement
  const theme = pickTheme(s, systemDark.matches)
  root.style.colorScheme = theme.mode
  root.dataset.theme = theme.mode
  for (const [k, v] of Object.entries(themeVars(theme, s.accent))) root.style.setProperty(k, v)
  root.style.setProperty('--note-font', FAMILIES[s.font] ?? `'${s.font.replace(/['"\\;{}]/g, '')}', var(--ui)`)
  root.style.setProperty('--note-size', `${s.fontSize}px`)
  root.style.setProperty('--note-leading', String(s.lineHeight))
  root.style.setProperty('--note-width', `${s.lineWidth}px`)
  let custom = document.getElementById('custom-css')
  if (!custom) {
    custom = document.createElement('style')
    custom.id = 'custom-css'
    document.head.append(custom)
  }
  if (custom.textContent !== s.customCss) custom.textContent = s.customCss
}

systemDark.addEventListener('change', () => current && applyTheme(current))
