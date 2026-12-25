import { CODE_COLORS } from './code.ts'

/** A theme is seven colors. Everything else on screen is worked out from them. */
export interface Theme {
  id: string
  name: string
  mode: 'light' | 'dark'
  /** Behind the writing. */
  paper: string
  /** Behind the sidebar. */
  desk: string
  ink: string
  accent: string
  danger: string
  highlight: string
  /** Calendar shading. */
  shade: string
}

const T = (id: string, name: string, mode: Theme['mode'], c: string): Theme => {
  const [paper, desk, ink, accent, danger, highlight, shade] = c.split(' ').map((x) => '#' + x) as [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
  ]
  return { id, name, mode, paper, desk, ink, accent, danger, highlight, shade }
}

//                                                paper  desk   ink    accent danger highl. shade
export const BUILT_IN: Theme[] = [
  T('graphite-light', 'Graphite', 'light', 'fbfcfc e8ecee 23282c 14604a b13f42 f7e58b 3c444b'),
  T('newsprint', 'Newsprint', 'light', 'f4f4f1 e6e6e1 1f1f1d 8a2b2b 8a2b2b f2dd7e 4a4a46'),
  T('drafting', 'Drafting film', 'light', 'f7fafd e1eaf3 17273a 1f5fa8 b0383e ffe58a 2f5480'),
  T('eraser', 'Pink eraser', 'light', 'fffafa f6e4e5 33262a a83a5b 9b2f22 ffe49a 84505f'),
  T('legal-pad', 'Legal pad', 'light', 'fffde9 f3edc4 2a2a35 2d4fa2 b8333b ffd1a8 5a5a72'),
  T('solarized-light', 'Solarized', 'light', 'fdf6e3 eee8d5 3b525b 1f77b8 c4302b f5dd8f 586e75'),
  T('contrast-light', 'High contrast', 'light', 'ffffff f0f0f0 000000 0a3fbf b00000 ffee55 000000'),
  T('graphite-dark', 'Graphite', 'dark', '22272b 1a1e21 dbe1e5 7cc7a9 ee9896 6b5f1c a8b4bd'),
  T('blueprint', 'Blueprint', 'dark', '14304f 0f2540 dfeaf6 8cc4f5 ffa79c 5d6420 9dbfe0'),
  T('blackboard', 'Blackboard', 'dark', '24312c 1b2621 e6ece4 f0cf72 f3a08f 5b6426 b9cbbf'),
  T('nord', 'Nord', 'dark', '2e3440 272c36 e5e9f0 88c0d0 e39aa2 665c33 a9b8d0'),
  T('gruvbox-dark', 'Gruvbox', 'dark', '282828 1f1f1f ebdbb2 fabd2f fb7b6b 6a5418 bdae93'),
  T('solarized-dark', 'Solarized', 'dark', '002b36 00222b c5d0d0 4fb0ee f58a80 555a10 93a1a1'),
  T('midnight', 'Midnight', 'dark', '000000 0b0d10 d2d7dc 9db7ff ff9b95 54491a 8f9bb3'),
  T('contrast-dark', 'High contrast', 'dark', '000000 141414 ffffff ffe04a ff9d9d 6b5a00 ffffff'),
]

export const ACCENTS: [string, string][] = [
  ['Lacquer green', '#1a7a5e'],
  ['Drafting blue', '#2a6fc4'],
  ['Violet', '#7a55c7'],
  ['Eraser pink', '#c74f76'],
  ['Red pencil', '#c2403a'],
  ['Ochre', '#b07a14'],
  ['Teal', '#16808c'],
  ['Lead', '#6a737b'],
]

export const isHex = (s: unknown): s is string => typeof s === 'string' && /^#[0-9a-f]{6}$/i.test(s)

type RGB = [number, number, number]
const rgb = (h: string): RGB => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as RGB
const hex = (c: RGB) =>
  '#' +
  c
    .map((n) =>
      Math.round(Math.max(0, Math.min(255, n)))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')
/** `t` = 0 gives `a`, 1 gives `b`. */
export const mix = (a: string, b: string, t: number) => {
  const [x, y] = [rgb(a), rgb(b)]
  return hex(x.map((n, i) => n + (y[i]! - n) * t) as RGB)
}
const luminance = (h: string) => {
  const [r, g, b] = rgb(h).map((n) => {
    const c = n / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }) as RGB
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
export const contrast = (a: string, b: string) => {
  const [x, y] = [luminance(a), luminance(b)]
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

/** Moves `color` toward black or white until it can be read on every background given. */
export function readable(color: string, backgrounds: string[], ratio: number): string {
  const worst = (c: string) => Math.min(...backgrounds.map((b) => contrast(c, b)))
  if (worst(color) >= ratio) return color
  let best = color
  for (const end of ['#000000', '#ffffff'])
    for (let t = 0.04; t <= 1.001; t += 0.04) {
      const c = mix(color, end, Math.min(t, 1))
      if (worst(c) > worst(best)) best = c
      if (worst(c) >= ratio) break
    }
  return best
}

/** The CSS variables for a theme. Text always stays legible, whatever colors were picked. */
export function themeVars(t: Theme, accentOverride = ''): Record<string, string> {
  const dark = t.mode === 'dark'
  const accent = isHex(accentOverride) ? accentOverride : t.accent
  const ink = readable(t.ink, [t.paper, t.desk], 7)
  const raised = dark ? mix(t.paper, '#ffffff', 0.05) : mix(t.paper, '#ffffff', 0.7)
  const soft = mix(t.paper, accent, dark ? 0.24 : 0.17)
  const backs = [t.paper, t.desk, raised]
  const highlight = contrast(ink, t.highlight) >= 4.5 ? t.highlight : mix(t.paper, t.highlight, 0.4)
  const code = (c: string) => readable(mix(c, ink, 0.12), [t.desk], 4.5)
  return {
    '--paper': t.paper,
    '--desk': t.desk,
    '--raised': raised,
    '--ink': ink,
    '--lead': readable(mix(ink, t.paper, 0.38), backs, 4.6),
    '--line': mix(t.paper, ink, dark ? 0.17 : 0.18),
    '--hover': mix(t.desk, ink, 0.08),
    '--accent': accent,
    '--on-accent': readable(contrast(accent, '#ffffff') >= 4 ? '#ffffff' : '#101010', [accent], 4.5),
    '--accent-soft': soft,
    '--link': readable(accent, [t.paper, t.desk, raised, soft], 4.5),
    '--danger': readable(t.danger, backs, 4.5),
    '--on-danger': readable(t.paper, [readable(t.danger, backs, 4.5)], 4.5),
    '--marker': highlight,
    '--shade': rgb(readable(t.shade, [t.desk], 4)).join(' '),
    '--shadow': dark
      ? '0 12px 40px rgb(0 0 0 / 0.5), 0 0 0 1px rgb(255 255 255 / 0.07)'
      : '0 12px 40px rgb(20 28 36 / 0.22), 0 2px 6px rgb(20 28 36 / 0.12)',
    '--code-keyword': code(CODE_COLORS[dark ? 'dark' : 'light'].keyword),
    '--code-string': code(CODE_COLORS[dark ? 'dark' : 'light'].string),
    '--code-number': code(CODE_COLORS[dark ? 'dark' : 'light'].number),
    '--code-name': code(CODE_COLORS[dark ? 'dark' : 'light'].name),
  }
}

const COLORS = ['paper', 'desk', 'ink', 'accent', 'danger', 'highlight', 'shade'] as const
export type ThemeColor = (typeof COLORS)[number]
export const COLOR_LABELS: Record<ThemeColor, string> = {
  paper: 'Page',
  desk: 'Sidebar',
  ink: 'Text',
  accent: 'Accent',
  danger: 'Warnings',
  highlight: 'Highlighter',
  shade: 'Calendar shading',
}

/** Reads a theme someone shared, refusing anything that isn't one. */
export function parseTheme(json: string, id: string): Theme {
  let t: Record<string, unknown>
  try {
    t = JSON.parse(json)
  } catch {
    throw new Error('That isn’t a theme. Paste the whole text, including the { and }.')
  }
  const missing = COLORS.filter((c) => !isHex(t?.[c]))
  if (missing.length) throw new Error(`The theme needs colors like #a1b2c3 for: ${missing.join(', ')}.`)
  return {
    id,
    name: typeof t.name === 'string' && t.name.trim() ? t.name.trim().slice(0, 40) : 'Imported theme',
    mode: t.mode === 'dark' || t.mode === 'light' ? t.mode : luminance(t.paper as string) < 0.2 ? 'dark' : 'light',
    ...(Object.fromEntries(COLORS.map((c) => [c, (t[c] as string).toLowerCase()])) as Record<ThemeColor, string>),
  }
}

export const shareTheme = ({ id: _, ...t }: Theme) => JSON.stringify(t, null, 2)

export function pickTheme(
  s: { theme: 'system' | 'light' | 'dark'; lightTheme: string; darkTheme: string; customThemes: Theme[] },
  systemDark: boolean,
): Theme {
  const mode = s.theme === 'system' ? (systemDark ? 'dark' : 'light') : s.theme
  const all = [...BUILT_IN, ...s.customThemes].filter((t) => t.mode === mode)
  return all.find((t) => t.id === (mode === 'dark' ? s.darkTheme : s.lightTheme)) ?? all[0]!
}
