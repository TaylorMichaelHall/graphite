import { useState } from 'react'
import type { Theme, ThemeColor } from '../shared/themes.ts'
import { ACCENTS, BUILT_IN, COLOR_LABELS, parseTheme, pickTheme, shareTheme, themeVars } from '../shared/themes.ts'
import type { Settings } from '../shared/types.ts'
import { Range } from './Settings.tsx'
import { ask } from './ui.tsx'

interface Props {
  settings: Settings
  change: (patch: Partial<Settings>) => void
}

/** A thumbnail of the app in a theme's own colors. */
function Swatch({ theme }: { theme: Theme }) {
  const v = themeVars(theme)
  return (
    <svg viewBox="0 0 126 74" aria-hidden="true">
      <rect width="126" height="74" fill={v['--paper']} />
      <rect width="38" height="74" fill={v['--desk']} />
      <rect x="6" y="8" width="26" height="7" rx="2" fill={v['--accent']} />
      {Array.from({ length: 12 }, (_, i) => (
        <rect
          key={i}
          x={6 + (i % 4) * 7}
          y={22 + Math.floor(i / 4) * 7}
          width="5"
          height="5"
          rx="1"
          fill={`rgb(${v['--shade']})`}
          opacity={[0.15, 0.4, 0.75, 1][(i * 7) % 4]}
        />
      ))}
      <rect x="48" y="12" width="42" height="7" rx="1.5" fill={v['--ink']} />
      <rect x="48" y="28" width="66" height="3.4" rx="1" fill={v['--lead']} />
      <rect x="48" y="36" width="34" height="3.4" rx="1" fill={v['--lead']} />
      <rect x="85" y="36" width="22" height="3.4" rx="1" fill={v['--link']} />
      <rect x="48" y="43" width="28" height="6" rx="1" fill={v['--marker']} />
      <rect x="50" y="44.4" width="24" height="3.4" rx="1" fill={v['--ink']} />
      <rect x="48" y="54" width="58" height="3.4" rx="1" fill={v['--lead']} />
    </svg>
  )
}

export function Appearance({ settings: s, change }: Props) {
  const active = pickTheme(s, matchMedia('(prefers-color-scheme: dark)').matches)
  const editing = s.customThemes.find((t) => t.id === active.id)
  const [css, setCss] = useState(s.customCss)

  const choose = (t: Theme) =>
    change({
      [t.mode === 'dark' ? 'darkTheme' : 'lightTheme']: t.id,
      ...(s.theme !== 'system' && s.theme !== t.mode ? { theme: t.mode } : {}),
    })
  const add = (t: Theme) =>
    change({
      customThemes: [...s.customThemes, t],
      [t.mode === 'dark' ? 'darkTheme' : 'lightTheme']: t.id,
      theme: s.theme === 'system' && t.mode === active.mode ? 'system' : t.mode,
    })
  const update = (patch: Partial<Theme>) =>
    change({ customThemes: s.customThemes.map((t) => (t.id === editing!.id ? { ...t, ...patch } : t)) })
  const newId = () => `custom-${Date.now().toString(36)}`

  const group = (mode: Theme['mode'], label: string) => (
    <>
      <h3>{label}</h3>
      <div className="themes">
        {[...BUILT_IN, ...s.customThemes]
          .filter((t) => t.mode === mode)
          .map((t) => {
            const on = pickTheme({ ...s, theme: mode }, mode === 'dark').id === t.id
            return (
              <button key={t.id} className={`theme ${on ? 'on' : ''}`} aria-pressed={on} onClick={() => choose(t)}>
                <Swatch theme={t} />
                <span>{t.name}</span>
              </button>
            )
          })}
      </div>
    </>
  )

  return (
    <>
      <div className="setting">
        <span>Mode</span>
        <div className="modes" role="group" aria-label="Mode">
          {(
            [
              ['system', 'Match system'],
              ['light', 'Light'],
              ['dark', 'Dark'],
            ] as const
          ).map(([m, label]) => (
            <button
              key={m}
              className={s.theme === m ? 'on' : ''}
              aria-pressed={s.theme === m}
              onClick={() => change({ theme: m })}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      {s.theme !== 'dark' && group('light', 'Light theme')}
      {s.theme !== 'light' && group('dark', 'Dark theme')}

      <h3>Accent color</h3>
      <div className="accents">
        <button className={s.accent ? '' : 'primary'} onClick={() => change({ accent: '' })}>
          From theme
        </button>
        {ACCENTS.map(([name, c]) => (
          <button
            key={c}
            className={`dot ${s.accent === c ? 'on' : ''}`}
            style={{ background: c }}
            title={name}
            aria-label={name}
            aria-pressed={s.accent === c}
            onClick={() => change({ accent: c })}
          />
        ))}
        <input
          type="color"
          aria-label="Pick any color"
          title="Pick any color"
          value={s.accent || active.accent}
          onChange={(e) => change({ accent: e.target.value })}
        />
      </div>

      <h3>Your own themes</h3>
      <div className="accents">
        <button onClick={() => add({ ...active, id: newId(), name: `${active.name} copy` })}>
          Copy {active.name} and edit
        </button>
        <button
          onClick={() => {
            let made: Theme
            void ask({
              title: 'Import a theme',
              body: 'Paste a theme that was copied from Graphite.',
              value: '',
              confirm: 'Import',
              run: (v) => void (made = parseTheme(v, newId())),
            }).then((v) => v !== null && add(made))
          }}
        >
          Import…
        </button>
        <button
          onClick={(e) => {
            const b = e.currentTarget
            void navigator.clipboard.writeText(shareTheme(active)).then(() => {
              b.textContent = 'Copied'
              setTimeout(() => (b.textContent = 'Copy theme to share'), 1500)
            })
          }}
        >
          Copy theme to share
        </button>
      </div>
      {editing && (
        <div className="theme-editor">
          <label className="field">
            <span>Name</span>
            <input value={editing.name} maxLength={40} onChange={(e) => update({ name: e.target.value })} />
          </label>
          <div className="colors">
            {(Object.entries(COLOR_LABELS) as [ThemeColor, string][]).map(([k, label]) => (
              <label key={k}>
                {label}
                <input type="color" value={editing[k]} onChange={(e) => update({ [k]: e.target.value })} />
              </label>
            ))}
          </div>
          <p>If a color would make text hard to read, Graphite adjusts it.</p>
          <div className="actions start">
            <button onClick={() => change({ customThemes: s.customThemes.filter((t) => t.id !== editing.id) })}>
              Delete this theme
            </button>
          </div>
        </div>
      )}

      <h3>Size of everything</h3>
      <Range
        label="Interface scale"
        value={s.interfaceScale}
        min={80}
        max={160}
        step={5}
        unit="%"
        onChange={(interfaceScale) => change({ interfaceScale })}
      />

      <h3>Custom CSS</h3>
      <p>
        For changes the options above don’t cover. If something goes wrong,{' '}
        {navigator.userAgent.includes('Mac') ? '⌘⌥,' : 'Ctrl+Alt+,'} removes it.
      </p>
      <textarea
        aria-label="Custom CSS"
        spellCheck={false}
        value={css}
        placeholder=".cm-line.cm-h1 { color: var(--link); }"
        onChange={(e) => setCss(e.target.value)}
      />
      <div className="actions start">
        <button disabled={css === s.customCss} onClick={() => change({ customCss: css })}>
          Apply CSS
        </button>
      </div>
    </>
  )
}
