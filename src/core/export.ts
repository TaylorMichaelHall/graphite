import path from 'node:path'
import type { Zippable } from 'fflate'
import { strToU8, zipSync } from 'fflate'
import { CODE_COLORS } from '../shared/code.ts'
import { LinkResolver, parseWikiLinks } from '../shared/links.ts'
import { cutPart, EMBED_DEPTH, embedKey } from '../shared/parts.ts'
import { basename, dirname, isHidden, isImage, isMarkdown, join, titleOf } from '../shared/paths.ts'
import { findTags } from '../shared/tags.ts'
import type { ExportScope } from '../shared/types.ts'
import type { Highlighter } from './highlight.ts'
import type { Embedded, RenderEnv } from './markdown.ts'
import { plainLinks, slug, toHtml } from './markdown.ts'
import type { Item } from './sevenzip.ts'
import type { Vault } from './vault.ts'

export interface Doc {
  path: string
  title: string
  text: string
  time: number
}

export interface Bundle {
  name: string
  docs: Doc[]
  /** Everything that isn't a note. */
  others: string[]
  links: LinkResolver
  /** Text of every note shown inside another, by path. */
  texts: Map<string, string>
  /** Pictures only seen in notes shown inside others. */
  inner: string[]
  read(path: string): Promise<Uint8Array>
}

/** Collects what's being exported: the notes, plus any pictures they show. */
export async function gather(vault: Vault, scope: ExportScope): Promise<Bundle> {
  const all = vault.list().filter((f) => !isHidden(f.path))
  const within = (p: string) =>
    scope.kind === 'vault' || (scope.kind === 'note' ? p === scope.path : p.startsWith(scope.path + '/'))
  const links = new LinkResolver(all.map((f) => f.path))
  const docs: Doc[] = []
  const others = new Set<string>()
  const inner = new Set<string>()
  const texts = new Map<string, string>()
  const seen = new Set<string>()
  /** Fetches the notes a note shows, the ones those show, and their pictures. */
  const follow = async (text: string, from: string) => {
    for (const l of parseWikiLinks(text)) {
      const p = l.embed && (l.target ? links.resolve(l.target) : from)
      if (!p || !isMarkdown(p) || seen.has(embedKey(p, l.heading))) continue
      seen.add(embedKey(p, l.heading))
      if (!texts.has(p)) texts.set(p, (await vault.readText(p)).text)
      const part = cutPart(texts.get(p)!, l.heading)
      if (part === null) continue
      for (const t of pictures(part)) {
        const x = links.resolve(t)
        if (x && isImage(x)) inner.add(x)
      }
      await follow(part, p)
    }
  }
  for (const f of all) {
    if (!within(f.path)) continue
    if (!isMarkdown(f.path)) {
      others.add(f.path)
      continue
    }
    const { text } = await vault.readText(f.path)
    docs.push({ path: f.path, title: titleOf(f.path), text, time: f.time })
    for (const t of pictures(text)) {
      const p = links.resolve(t)
      if (p && isImage(p)) others.add(p)
    }
    await follow(text, f.path)
  }
  if (!docs.length && !others.size) throw new Error('There’s nothing here to export yet.')
  const name = scope.kind === 'vault' ? path.basename(vault.folder.root) : titleOf(scope.path)
  return {
    name,
    docs,
    others: [...others],
    inner: [...inner].filter((p) => !others.has(p)),
    texts,
    links,
    read: (p) => vault.readBytes(p),
  }
}

function pictures(text: string): string[] {
  const md = [...text.matchAll(/!\[[^\]]*\]\(<?([^)>\s]+)/g)].map((m) => {
    try {
      return decodeURIComponent(m[1]!).replace(/^\.\//, '')
    } catch {
      return m[1]!
    }
  })
  return [
    ...parseWikiLinks(text)
      .filter((l) => l.embed)
      .map((l) => l.target),
    ...md,
  ]
}

/** What ![[target#heading]] in the note at `path` shows, or null if it should be a link. */
export function embedded(
  b: Bundle,
  path: string,
  trail: string[],
  target: string,
  heading: string,
  alias: string,
): Omit<Embedded, 'href'> | null {
  const p = target ? b.links.resolve(target) : path
  const text = p && b.texts.get(p)
  if (!p || text === undefined || text === null) return null
  if (trail.length > EMBED_DEPTH || trail.includes(embedKey(p, heading))) return null
  const part = cutPart(text, heading)
  if (part === null) return null
  const of = heading.includes('^') ? [] : heading.split('#').filter(Boolean)
  return { title: alias || [titleOf(p), ...of].join(' › '), path: p, text: part }
}

/** Colours code in any of these notes. The languages are a file of their own, so they don't slow down starting the app. */
export async function colors(b: Bundle): Promise<Highlighter> {
  const { highlighter } = await import('./highlight.ts')
  return highlighter([...b.docs.map((d) => d.text), ...b.texts.values()])
}

/** A note as HTML, with the notes it shows inside it. `make` gives the rest of the env for a note at a path. */
function render(
  b: Bundle,
  text: string,
  path: string,
  prefix: string,
  code: Highlighter,
  make: (path: string) => RenderEnv,
  trail = [embedKey(path, '')],
): string {
  const env = make(path)
  let n = 0
  return toHtml(text, {
    ...env,
    code,
    idPrefix: prefix,
    embed(t, h, alias) {
      const e = embedded(b, path, trail, t, h, alias)
      if (!e) return null
      // Headings and footnotes in it need ids of their own.
      const html = render(b, e.text, e.path, `${prefix}e${++n}-`, code, make, [...trail, embedKey(e.path, h)])
      return { ...e, href: env.href(t, h), html }
    },
  })
}

/** Where a heading is on its page. */
const anchor = (h: string) => (h.includes('^') ? '' : slug(h.slice(h.lastIndexOf('#') + 1)))

export type Files = Map<string, Uint8Array>

const relative = (from: string, to: string) =>
  path.posix
    .relative(dirname(from) || '.', to)
    .split('/')
    .map(encodeURIComponent)
    .join('/')

export async function asMarkdown(b: Bundle, standardLinks: boolean): Promise<Files> {
  const out: Files = new Map()
  for (const d of b.docs) {
    const env: RenderEnv = {
      href: (t, h) => {
        const p = t ? b.links.resolve(t) : d.path
        return p && relative(d.path, p) + (anchor(h) && `#${anchor(h)}`)
      },
      image: (t) => {
        const p = b.links.resolve(t)
        return p && relative(d.path, p)
      },
    }
    out.set(d.path, strToU8(standardLinks ? plainLinks(d.text, env) : d.text))
  }
  for (const p of b.others) out.set(p, await b.read(p))
  return out
}

const codeCss = (mode: 'light' | 'dark') =>
  Object.entries(CODE_COLORS[mode])
    .map(([kind, color]) => `.c-${kind} { color: ${color}; }`)
    .join(' ')

const CSS = `
body { font: 17px/1.62 system-ui, sans-serif; color: #23282c; background: #fff; max-width: 42em; margin: 0 auto; padding: 2.5em 1.4em 5em; overflow-wrap: anywhere; }
h1, h2, h3, h4 { line-height: 1.25; margin: 1.5em 0 .5em; } h1.title { font-size: 2em; margin-top: 0; }
a { color: #14604a; } img { max-width: 100%; height: auto; } mark { background: #f7e58b; }
blockquote { margin: 1em 0; padding-left: 1em; border-left: 3px solid #d0d7db; }
code, pre { font-family: ui-monospace, monospace; font-size: .92em; background: #eef1f2; border-radius: 4px; } code { padding: .1em .3em; }
pre { padding: .8em 1em; overflow: auto; white-space: pre-wrap; } pre code { padding: 0; font-size: 1em; }
table { border-collapse: collapse; } th, td { border: 1px solid #d0d7db; padding: .3em .7em; text-align: left; }
.callout { margin: 1em 0; padding: .7em 1em; border-radius: 6px; --c: #2f7de0; background: color-mix(in srgb, var(--c) 9%, transparent); border-left: 3px solid var(--c); } .callout > :last-child { margin-bottom: 0; }
.callout-title { font-weight: 650; margin: 0; } summary { cursor: pointer; } .callout.teal { --c: #109b92; } .callout.green { --c: #2d9d57; } .callout.orange { --c: #d97a16; } .callout.red { --c: #d64545; } .callout.purple { --c: #8a5cd6; } .callout.gray { --c: #7c858b; }
.embed { margin: 1em 0; padding-left: 1em; border-left: 2px solid #8fb5a7; } .embed-title { margin: 0; font-size: .85em; font-weight: 600; } .embed > :last-child { margin-bottom: 0; }
.footnotes { font-size: .9em; } .footnotes-sep { margin-top: 3em; } .footnote-ref a, .footnote-backref { text-decoration: none; }
hr { border: 0; border-top: 1px solid #d0d7db; margin: 2em 0; } li.task { list-style: none; margin-left: -1.4em; }
nav ul { list-style: none; padding-left: 1.1em; } nav > ul { padding: 0; }
${codeCss('light')} .c-comment { font-style: italic; }`
const DARK = `@media (prefers-color-scheme: dark) { body { background: #22272b; color: #dbe1e5; } a { color: #7cc7a9; } code, pre { background: #1a1e21; } th, td, hr, blockquote { border-color: #394147; } mark { background: #6b5f1c; color: inherit; } ${codeCss('dark')} }`

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

const page = (title: string, inner: string, css = CSS + DARK) =>
  `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>${esc(title)}</title>\n<style>${css}</style>\n</head>\n<body>\n${inner}\n</body>\n</html>\n`

const MIME: Record<string, string> = { jpg: 'jpeg', svg: 'svg+xml' }
export const mimeOf = (p: string) => {
  const ext = p.slice(p.lastIndexOf('.') + 1).toLowerCase()
  return `image/${MIME[ext] ?? ext}`
}

/** One page per note with an index, linked together. */
export async function asSite(b: Bundle): Promise<Files> {
  const code = await colors(b)
  const out: Files = new Map()
  const included = new Set([...b.docs.map((d) => d.path), ...b.others, ...b.inner])
  const html = (p: string) => (isMarkdown(p) ? p.replace(/\.md$/i, '.html') : p)
  const top = b.docs.some((d) => html(d.path).toLowerCase() === 'index.html') ? 'contents.html' : 'index.html'
  for (const d of b.docs) {
    const inner = render(b, d.text, d.path, '', code, (at) => ({
      href: (t, h) => {
        const p = t ? b.links.resolve(t) : at
        return p && included.has(p) ? relative(d.path, html(p)) + (anchor(h) && `#${anchor(h)}`) : null
      },
      image: (t) => {
        const p = b.links.resolve(t)
        return p && included.has(p) ? relative(d.path, p) : null
      },
    }))
    out.set(
      html(d.path),
      strToU8(
        page(
          d.title,
          `<p><a href="${relative(d.path, top)}">All notes</a></p>\n<h1 class="title">${esc(d.title)}</h1>\n${inner}`,
        ),
      ),
    )
  }
  interface Dir {
    dirs: Map<string, Dir>
    docs: Doc[]
  }
  const root: Dir = { dirs: new Map(), docs: [] }
  for (const d of b.docs) {
    let at = root
    for (const part of dirname(d.path).split('/').filter(Boolean)) {
      if (!at.dirs.has(part)) at.dirs.set(part, { dirs: new Map(), docs: [] })
      at = at.dirs.get(part)!
    }
    at.docs.push(d)
  }
  const tree = (d: Dir): string =>
    `<ul>${[...d.dirs].map(([n, x]) => `<li><strong>${esc(n)}</strong>${tree(x)}</li>`).join('')}${d.docs.map((x) => `<li><a href="${relative('', html(x.path))}">${esc(x.title)}</a></li>`).join('')}</ul>`
  out.set(top, strToU8(page(b.name, `<h1 class="title">${esc(b.name)}</h1>\n<nav>${tree(root)}</nav>`)))
  for (const p of [...b.others, ...b.inner]) out.set(p, await b.read(p))
  return out
}

/** Every note in one page, with pictures from `image`. Used for single web pages and PDFs. */
export async function asOnePage(
  b: Bundle,
  image: (path: string) => Promise<string | null>,
  extraCss = '',
  print = false,
): Promise<string> {
  const code = await colors(b)
  const sources = new Map<string, string>()
  for (const p of [...b.others, ...b.inner]) {
    if (!isImage(p)) continue
    const src = await image(p)
    if (src) sources.set(p, src)
  }
  const id = new Map(b.docs.map((d, i) => [d.path, `n${i}`]))
  const parts = b.docs.map((d) => {
    const inner = render(b, d.text, d.path, `${id.get(d.path)}-`, code, (at) => ({
      unfold: print,
      href: (t, h) => {
        const p = t ? b.links.resolve(t) : at
        return p && id.has(p) ? `#${id.get(p)}${anchor(h) && `-${anchor(h)}`}` : null
      },
      image: (t) => sources.get(b.links.resolve(t) ?? '') ?? null,
    }))
    return `<section id="${id.get(d.path)}">\n<h1 class="title">${esc(d.title)}</h1>\n${inner}</section>`
  })
  const css = CSS + (print ? '' : DARK) + '\nsection + section { margin-top: 5em; }' + extraCss
  return page(b.name, parts.join('\n'), css)
}

export const dataUri = async (b: Bundle, p: string) =>
  `data:${mimeOf(p)};base64,${Buffer.from(await b.read(p)).toString('base64')}`

export function asJson(b: Bundle): string {
  return JSON.stringify(
    {
      format: 'graphite-export',
      version: 1,
      vault: b.name,
      exported: new Date().toISOString(),
      notes: b.docs.map((d) => ({
        path: d.path,
        title: d.title,
        modified: new Date(d.time).toISOString(),
        tags: [...new Set(findTags(d.text).map((t) => t.name))],
        links: [
          ...new Set(parseWikiLinks(d.text).map((l) => (l.target ? (b.links.resolve(l.target) ?? l.target) : d.path))),
        ],
        text: d.text,
      })),
      files: b.others,
    },
    null,
    2,
  )
}

/** Exact copies of the files, with their dates and any empty folders, for an encrypted archive. */
export function asItems(b: Bundle, vault: Vault, scope: ExportScope): Item[] {
  const times = new Map(vault.list().map((f) => [f.path, f.time]))
  const items: Item[] = [...b.docs.map((d) => d.path), ...b.others]
    .sort()
    .map((p) => ({ path: join(b.name, p), time: times.get(p)!, read: () => b.read(p) }))
  for (const [p, time] of times) {
    const dir = dirname(p)
    if (basename(p) !== '.keep' || !dir || isHidden(dir)) continue
    if (scope.kind === 'vault' || (scope.kind === 'folder' && `${dir}/`.startsWith(scope.path + '/')))
      items.push({ path: join(b.name, dir), time, read: null })
  }
  return items
}

export function asZip(files: Files, root: string): Uint8Array {
  const z: Zippable = {}
  // Pictures and encrypted files don't get smaller, so just store them.
  for (const [p, data] of files)
    z[join(root, p)] = [data, { level: /\.(md|html|json|txt|csv|svg)$/i.test(basename(p)) ? 6 : 0 }]
  return zipSync(z)
}
