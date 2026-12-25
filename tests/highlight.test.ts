import { strFromU8, unzipSync } from 'fflate'
import { afterAll, expect, test } from 'vitest'
import { asDocx } from '../src/core/docx.ts'
import { asOnePage, asSite, gather } from '../src/core/export.ts'
import { highlighter } from '../src/core/highlight.ts'
import { Vault } from '../src/core/vault.ts'
import { CODE_COLORS } from '../src/shared/code.ts'
import { findLanguage } from '../src/shared/languages.ts'
import { cleanup, device, FAST, PASSWORD, tmp } from './helpers.ts'

afterAll(cleanup)

test('languages are found by name or file extension, and only when meant', () => {
  const names = (...all: string[]) => all.map((n) => findLanguage(n)?.name)
  expect(names('py', 'rs', 'kt', 'golang', 'JS', 'ts {1,3}', 'js{1}', 'jsonc', 'console')).toEqual([
    'Python',
    'Rust',
    'Kotlin',
    'Go',
    'JavaScript',
    'TypeScript',
    'JavaScript',
    'JSON',
    'Shell',
  ])
  for (const plain of ['', 'text', 'plaintext', 'output', 'mermaid', 'constructor'])
    expect(findLanguage(plain)).toBeNull()
})

test('colouring never changes the code', async () => {
  const samples: Record<string, string> = {
    py: 'def f(x):\n\treturn "é😀" # hi\n\n',
    html: '<a href="x">&amp;</a><script>let a = 1 // b\n</script>',
    sh: 'if [ "$A" ]; then echo 1; fi',
    rust: 'fn main( { let s = "unclosed',
    sql: "SELECT 'a' FROM b -- c",
  }
  const code = await highlighter(Object.entries(samples).map(([l, c]) => `> \`\`\`${l}\n${c}\n\`\`\``))
  for (const [l, text] of Object.entries(samples)) {
    const spans = code(text, l)!
    expect(spans.map((s) => s.text).join('')).toBe(text)
    expect(spans.some((s) => s.kind)).toBe(true)
  }
  expect(code('x', 'nonsense')).toBeNull()
})

test('exports colour code, and only code', async () => {
  const v = await Vault.create(await tmp(), PASSWORD, device('a'), FAST)
  await v.create(
    'Code.md',
    '![[In]]\n\n```js\nconst a = "<b>" // no\n\nf(1)\n```\n\n```text\n<i> if\n```\n\n    if x\n',
  )
  await v.create('In.md', '- list\n  ~~~py\n  if x: pass\n  ~~~\n')
  const b = await gather(v, { kind: 'note', path: 'Code.md' })
  const site = strFromU8((await asSite(b)).get('Code.html')!)
  for (const html of [site, await asOnePage(b, async () => null)]) {
    expect(html).toContain('<span class="c-keyword">const</span>')
    expect(html).toContain('<span class="c-string">&quot;&lt;b&gt;&quot;</span>')
    expect(html).toContain('<span class="c-comment">// no</span>')
    expect(html).toContain('<span class="c-keyword">if</span> x')
    expect(html).toContain('&lt;i&gt; if')
    expect(html).toContain(`.c-keyword { color: ${CODE_COLORS.dark.keyword}; }`)
  }
  // Paper is always light.
  expect(await asOnePage(b, async () => null, '', true)).not.toContain(CODE_COLORS.dark.keyword)

  const doc = strFromU8(unzipSync(await asDocx(b, () => null))['word/document.xml']!)
  const runs = [...doc.matchAll(/<w:r>.*?<\/w:r>/gs)].map((m) => m[0])
  const run = (text: string) => runs.find((r) => r.includes(`>${text}</w:t>`))
  expect(run('const')).toContain(CODE_COLORS.light.keyword.slice(1))
  expect(run('// no')).toContain('<w:i/>')
  expect(run('&lt;i&gt; if')).not.toContain('w:color')
  expect(doc.match(/<w:br\/>/g)).toHaveLength(2)
})
