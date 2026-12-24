import { expect, test } from 'vitest'
import type { Theme } from '../src/shared/themes.ts'
import { ACCENTS, BUILT_IN, contrast, parseTheme, pickTheme, shareTheme, themeVars } from '../src/shared/themes.ts'
import { DEFAULT_SETTINGS } from '../src/shared/types.ts'
import { rng } from './helpers.ts'

function check(t: Theme, accent = '') {
  const v = themeVars(t, accent) as Record<string, string>
  const pairs: [string, string, number][] = [
    ['--ink', '--paper', 6.9],
    ['--ink', '--desk', 4.5],
    ['--ink', '--raised', 4.5],
    ['--ink', '--marker', 4.4],
    ['--lead', '--paper', 4.5],
    ['--lead', '--desk', 4.5],
    ['--link', '--paper', 4.4],
    ['--link', '--accent-soft', 4.4],
    ['--on-accent', '--accent', 4.4],
    ['--danger', '--paper', 4.4],
    ['--on-danger', '--danger', 4.4],
    ['--code-string', '--desk', 4.4],
  ]
  for (const [a, b, min] of pairs)
    expect(contrast(v[a]!, v[b]!), `${t.name} ${accent}: ${a} on ${b}`).toBeGreaterThanOrEqual(min)
}

test('every built-in theme is legible with every accent', () => {
  for (const t of BUILT_IN) for (const a of ['', ...ACCENTS.map(([, c]) => c)]) check(t, a)
  expect(new Set(BUILT_IN.map((t) => t.id)).size).toBe(BUILT_IN.length)
})

test('careless custom colours still give readable links and buttons', () => {
  const r = rng(7)
  const any = () =>
    '#' +
    Math.floor(r() * 0xffffff)
      .toString(16)
      .padStart(6, '0')
  for (let i = 0; i < 500; i++) {
    const paper = any()
    const v = themeVars({ ...BUILT_IN[0]!, paper, desk: paper, ink: any(), accent: any() })
    expect(contrast(v['--ink']!, v['--paper']!)).toBeGreaterThanOrEqual(4.4)
    expect(contrast(v['--on-accent']!, v['--accent']!)).toBeGreaterThanOrEqual(4.4)
  }
})

test('sharing, importing and choosing', () => {
  const t = BUILT_IN.find((x) => x.id === 'nord')!
  expect(parseTheme(shareTheme(t), 'nord')).toEqual(t)
  expect(() => parseTheme('nope', 'x')).toThrow('isn’t a theme')
  expect(() => parseTheme('{"paper":"red; } body { }"}', 'x')).toThrow('paper')
  expect(pickTheme({ ...DEFAULT_SETTINGS, darkTheme: 'nord' }, true).id).toBe('nord')
  expect(pickTheme({ ...DEFAULT_SETTINGS, theme: 'dark', darkTheme: 'deleted' }, false).id).toBe('graphite-dark')
})
