import { copyFile, mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import react from '@vitejs/plugin-react'
import { build as esbuild } from 'esbuild'
import { build as vite } from 'vite'
import { licenses } from './licenses.mjs'

const root = path.resolve(import.meta.dirname, '..')
const out = path.join(root, 'dist')
await rm(out, { recursive: true, force: true })
await mkdir(out, { recursive: true })

const node = {
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'cjs',
  external: ['electron'],
  logLevel: 'warning',
  metafile: true,
  absWorkingDir: root,
}
/** Leaves the code highlighter out of main.cjs, to be loaded by the first export. */
const later = {
  name: 'later',
  setup: (b) =>
    b.onResolve({ filter: /\/highlight\.ts$/ }, (a) =>
      a.kind === 'dynamic-import' ? { path: './highlight.cjs', external: true } : null,
    ),
}
const [main, highlight, , renderer] = await Promise.all([
  esbuild({ ...node, entryPoints: ['src/main/main.ts'], outfile: 'dist/main.cjs', plugins: [later] }),
  esbuild({ ...node, entryPoints: ['src/core/highlight.ts'], outfile: 'dist/highlight.cjs' }),
  esbuild({ ...node, entryPoints: ['src/preload/preload.ts'], outfile: 'dist/preload.cjs' }),
  vite({
    root: path.join(root, 'src/renderer'),
    base: './',
    configFile: false,
    plugins: [react()],
    logLevel: 'warn',
    worker: { format: 'es' },
    build: {
      outDir: path.join(out, 'renderer'),
      emptyOutDir: true,
      target: 'chrome140',
      chunkSizeWarningLimit: 2000,
      modulePreload: false,
    },
  }),
  copyFile(path.join(root, 'build/icon.png'), path.join(out, 'icon.png')),
])

const modules = [renderer].flat().flatMap((r) => r.output.flatMap((o) => (o.type === 'chunk' ? o.moduleIds : [])))
await writeFile(
  path.join(out, 'THIRD-PARTY-LICENSES.txt'),
  await licenses(root, [main, highlight].flatMap((b) => Object.keys(b.metafile.inputs)).concat(modules)),
)
