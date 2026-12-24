// Drives the real app. Set S3_ENDPOINT (plus S3_KEY, S3_SECRET) to include sync,
// APP to test a packaged build, and SHOTS to a folder to keep screenshots.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { base, cleanup, editorText, everyFile, launch as start } from './driver.mjs'

const PASSWORD = 'correct horse battery'
const packaged = process.env.APP ? { executablePath: process.env.APP, args: [] } : {}
const launch = (name) => start(name, packaged)
const shot = async (page, name) =>
  process.env.SHOTS && page.screenshot({ path: path.join(process.env.SHOTS, `${name}.png`) })

async function until(what, fn, ms = 15_000) {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn().catch(() => false)
    if (v) return v
    if (Date.now() > end) throw new Error(`Timed out waiting for: ${what}`)
    await new Promise((r) => setTimeout(r, 60))
  }
}
async function create(d) {
  const { page } = d
  await page.fill('#folder', d.vault)
  await page.locator('input[type=password]').nth(0).fill(PASSWORD)
  await page.locator('input[type=password]').nth(1).fill(PASSWORD)
  await page.click('button.primary')
  await page.waitForSelector('.cm-content')
}
async function unlock(d) {
  await d.page.waitForSelector('form.unlock')
  await d.page.fill('input[type=password]', PASSWORD)
  await d.page.click('button.primary')
  await d.page.waitForSelector('.shell')
}
const call = (page, name, ...args) =>
  page.evaluate(
    async ([n, a]) => {
      const r = await window.bridge.call(n, a)
      if (!r.ok) throw new Error(r.error)
      return r.value
    },
    [name, args],
  )
const text = (page, p) => call(page, 'readText', p).then((r) => r.text)
const openNote = async (page, name) => {
  await page.keyboard.press('Control+o')
  await page.keyboard.type(name)
  await page.keyboard.press('Enter')
  await page.waitForFunction((n) => document.querySelector('.where')?.textContent?.includes(n), name)
  await page.waitForSelector('.cm-content')
}
/** Locking replaces the window's process, which Playwright can't follow, so look from the main process. */
const inWindow = (d, js) =>
  d.app.evaluate(({ BrowserWindow }, code) => BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(code), js)
const processId = (d) =>
  d.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getOSProcessId())

const SAMPLE = `# Heading one

Some **bold**, *italic*, ~~gone~~, ==marked== and \`code\` with a [site](https://example.com), a [[Garden plan]], and #tag-one.

- first point that is long enough to wrap around to a second line when the window is this wide, to check the hanging indent
    - nested
- [x] done thing
- [ ] open thing

1. one
2. two

> Quoted line
> second

\`\`\`js
const x = "hello" // comment
\`\`\`

| Plant | Count |
|---|---:|
| Tomato | **3** |
| [[Garden plan]] | 12 |

---

![[dot.png]]

The end`

async function editing() {
  const d = await launch('editing')
  const { page } = d
  await shot(page, 'create')
  await create(d)
  await shot(page, 'first-day')

  // Opening today shows a page but doesn't create a file until something is typed.
  assert.deepEqual(
    (await call(page, 'list')).filter((f) => f.path.endsWith('.md')),
    [],
  )
  await page.click('.cm-content')
  await page.keyboard.type('Met Ana about the [[Garden')
  await page.keyboard.type(' plan]].')
  const now = new Date()
  const iso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  await until(
    'autosave',
    async () => (await text(page, `daily_notes/${iso}.md`)) === 'Met Ana about the [[Garden plan]].',
  )

  // Following a link to a missing page creates it, and the backlink shows there.
  await page.click('.cm-wikilink')
  await page.waitForSelector('.title textarea')
  assert.equal(await page.inputValue('.title textarea'), 'Garden plan')
  await until('backlink', async () => (await page.locator('.backlinks').innerText()).includes('Met Ana'))

  // Renaming through the title rewrites the link.
  await page.fill('.title textarea', 'Allotment')
  await page.keyboard.press('Enter')
  await until('link rewrite', async () => (await text(page, `daily_notes/${iso}.md`)).includes('[[Allotment]]'))
  await page.keyboard.type('Beans')
  await until('typing after rename', async () => (await text(page, 'Allotment.md')) === 'Beans')
  assert(!(await call(page, 'list')).some((f) => f.path === 'Garden plan.md'))

  // Rendering, with and without the cursor in an element.
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  )
  await page.evaluate(async (b) => window.bridge.call('attach', ['dot.png', new Uint8Array(b)]), [...png])
  await call(page, 'createNote', 'Sample.md', SAMPLE)
  await call(page, 'createNote', 'Garden plan.md', '')
  await page.waitForTimeout(150)
  await openNote(page, 'Sample')
  await page.waitForSelector('.cm-table table')
  await page.waitForSelector('.cm-picture img')
  await until('code colours', () =>
    page.evaluate(() => [...document.querySelectorAll('.cm-block span')].some((x) => x.textContent === 'const')),
  )
  await page.locator('.cm-line', { hasText: 'The end' }).click()
  const shown = await page.innerText('.cm-content')
  for (const raw of ['# Heading', '**bold', '~~', '==', '`code', '](', '[[', '- [', '```', '|---'])
    assert(!shown.includes(raw), `“${raw}” should be hidden`)
  await shot(page, 'sample')
  await page.locator('.cm-strong').first().click()
  assert((await page.innerText('.cm-content')).includes('**bold**'), 'markers show around the cursor')
  await shot(page, 'sample-active')
  await page.locator('.cm-marker input').nth(1).click()
  await until('checkbox', async () => (await text(page, 'Sample.md')).includes('- [x] open thing'))
  assert.equal(await editorText(page), SAMPLE.replace('- [ ] open', '- [x] open'))

  // A change from elsewhere merges into what's being typed, cursor intact.
  await openNote(page, 'Allotment')
  await page.click('.cm-content')
  await page.keyboard.press('Control+End')
  await page.keyboard.type('\nPeas')
  await call(page, 'saveText', 'Allotment.md', 'Runner Beans', (await call(page, 'readText', 'Allotment.md')).blob)
  await page.keyboard.type(' and corn')
  await until('merge', async () => (await text(page, 'Allotment.md')) === 'Runner Beans\nPeas and corn')
  assert.equal(await editorText(page), 'Runner Beans\nPeas and corn')

  // Formatting shortcuts, list continuation and link completion.
  await page.keyboard.press('Control+n')
  await page.waitForFunction(() => document.activeElement?.matches('.title textarea'))
  await page.keyboard.type('Scratch')
  await page.keyboard.press('Enter')
  await until('rename', async () => (await page.locator('.where').innerText()) === 'Scratch.md')
  await page.waitForFunction(() => document.activeElement?.matches('.cm-content'))
  await page.keyboard.type('- one\ntwo\n\nword')
  await page.keyboard.press('Control+b')
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' [[Allo')
  await page.waitForSelector('.cm-tooltip-autocomplete')
  await shot(page, 'complete')
  await page.waitForTimeout(100)
  await page.keyboard.press('Enter')
  await until('completion', async () => (await editorText(page)) === '- one\n- two\n**word** [[Allotment]]')

  // Search, delete, restore.
  await page.keyboard.press('Control+Shift+f')
  await page.keyboard.type('runner')
  await page.waitForSelector('.snippet mark')
  await shot(page, 'search')
  await page.keyboard.press('Enter')
  await until('search result', async () => (await page.locator('.where').innerText()) === 'Allotment.md')
  await page.click('button[aria-label="Note actions"]')
  await page.click('.menu >> text=Delete')
  await page.click('.modal button.danger')
  await page.waitForSelector('.blank')
  await page.keyboard.press('Control+,')
  for (const t of ['Appearance', 'Writing', 'Daily notes', 'Sync', 'Vault', 'Deleted notes']) {
    await page.click(`.settings nav >> text="${t}"`)
    await page.waitForTimeout(80)
    await shot(page, `settings-${t.split(' ')[0].toLowerCase()}`)
  }
  await page.click('.lines button')
  await until('restore', async () => (await text(page, 'Allotment.md')).includes('Runner'))
  await page.keyboard.press('Escape')

  // A busier month, for the calendar and dark theme.
  for (let i = 1; i < 24; i++) {
    if (i % 5 === 0) continue
    const p = `daily_notes/${iso.slice(0, 8)}${String(i).padStart(2, '0')}.md`
    if (p.includes(iso)) continue
    await call(page, 'createNote', p, 'word '.repeat((i * 97) % 640))
  }
  await page.keyboard.press('Control+t')
  await page.waitForSelector('.day-title')
  await page.waitForTimeout(200)
  await shot(page, 'calendar')
  // Note actions appear once the day has something in it.
  const actions = page.locator('button[aria-label="Note actions"]')
  await page.click('button[aria-label="Next month"]')
  await page.locator('.day:not(.outside)').nth(9).click()
  await until('no actions on an unwritten day', async () => (await actions.count()) === 0)
  await page.click('.cm-content')
  await page.keyboard.type('Something happened')
  await until('actions once written', async () => (await actions.count()) === 1)
  await actions.click()
  await page.waitForSelector('.menu >> text="Earlier versions"')
  await page.keyboard.press('Escape')
  // Changing the date format takes existing days along, keeps the open one open, and can be cancelled.
  const names = async () =>
    (await call(page, 'list'))
      .map((f) => f.path)
      .filter((p) => p.startsWith('daily_notes/'))
      .sort()
  const before = await names()
  await page.keyboard.press('Control+,')
  await page.click('.settings nav >> text="Daily notes"')
  const pick = page.locator('.settings select').first()
  await pick.selectOption('MMMM D, YYYY')
  await page.click('.small >> text="Cancel"')
  assert.equal(await pick.inputValue(), 'YYYY-MM-DD')
  assert.deepEqual(await names(), before)
  await pick.selectOption('MMMM D, YYYY')
  await page.waitForSelector('text="Change and rename"')
  await shot(page, 'format-ask')
  await page.click('text="Change and rename"')
  await until('days renamed', async () =>
    (await names()).every((p) => /^daily_notes\/[A-Z][a-z]+ \d+, \d{4}\.md$/.test(p)),
  )
  assert.equal((await names()).length, before.length)
  await until('new format chosen', async () => (await pick.inputValue()) === 'MMMM D, YYYY')
  await pick.selectOption('custom')
  const custom = page.locator('.settings input').nth(1)
  await custom.fill('MM-DD')
  await custom.press('Enter')
  await until('bad format explained', async () => (await page.innerText('.settings')).includes('Include the year'))
  await shot(page, 'format-custom')
  await page.keyboard.press('Escape')
  await page.waitForSelector('.day-title')
  assert.match(await editorText(page), /Something happened/)
  assert.match(await page.innerText('.where'), /^daily_notes\/[A-Z][a-z]+ 10, /)
  assert.equal(await page.locator('.day.selected').innerText(), '10')
  await page.click('.day-title >> xpath=ancestor::main >> text="Day after"')
  await page.click('.cm-content')
  await page.keyboard.type('The next day')
  await until('new days use the format', async () => (await names()).some((p) => / 11, /.test(p)))
  await openNote(page, 'Sample')
  await call(page, 'setSettings', { theme: 'dark', font: 'serif' })
  await page.waitForTimeout(200)
  await shot(page, 'dark')
  assert.deepEqual(d.errors, [])
  await d.close()
}

async function secrecy() {
  const d = await launch('secrecy')
  const { page } = d
  await create(d)
  await page.click('.cm-content')
  await page.keyboard.type('XYZZYBODY my private day')
  await call(page, 'createNote', 'XYZZYTITLE.md', 'more XYZZYBODY')
  await page.waitForTimeout(100)
  await openNote(page, 'XYZZYTITLE')
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' LASTWORDS')
  const pid = await processId(d)
  await page.keyboard.press('Control+l') // straight after typing, before autosave
  await until('lock screen', () => inWindow(d, `!!document.querySelector('form.unlock')`))
  assert.notEqual(await processId(d), pid, 'the old window process is gone')
  assert.equal(await inWindow(d, `document.body.innerText.includes('XYZZY')`), false)
  assert.match((await inWindow(d, `bridge.call('list', [])`)).error, /locked/)
  // Unlock again in the same run, which waits for the previous session to finish closing.
  assert.match(
    (await inWindow(d, `bridge.call('unlock', [${JSON.stringify(d.vault)}, 'wrong'])`)).error,
    /doesn’t open/,
  )
  assert.equal(
    (await inWindow(d, `bridge.call('unlock', [${JSON.stringify(d.vault)}, ${JSON.stringify(PASSWORD)}])`)).ok,
    true,
  )
  assert.equal((await inWindow(d, `bridge.call('readText', ['XYZZYTITLE.md'])`)).value.text, 'more XYZZYBODY LASTWORDS')
  await d.close()

  // Reopen: back where we were. Then quit with text unsaved.
  const again = await launch('secrecy')
  await shot(again.page, 'lock')
  await unlock(again)
  await until('restored', async () => (await editorText(again.page)) === 'more XYZZYBODY LASTWORDS')
  assert.equal(await again.page.locator('.where').innerText(), 'XYZZYTITLE.md')
  await again.page.keyboard.press('Control+End')
  await again.page.keyboard.type(' ATQUIT')
  await again.close()
  const files = [...(await everyFile(d.home)), ...(await everyFile(d.config))]
  assert(files.length > 5)
  for (const [p, data] of files) {
    assert(!/XYZZY/.test(p), `readable name on disk: ${p}`)
    for (const enc of ['latin1', 'utf16le'])
      assert(!/XYZZY|LASTWORDS|daily_notes|correct horse/.test(data.toString(enc)), `readable text on disk: ${p}`)
  }
  const outside = files
    .map(([p]) => path.relative(d.home, p))
    .filter((p) => !p.startsWith('vault/') && !p.startsWith('run/'))
  console.log('  files outside vault and memory:', [...new Set(outside)].join(', '))

  const e = await launch('secrecy')
  await unlock(e)
  await until('quit save', async () => (await editorText(e.page)).endsWith('ATQUIT'))

  // Import from Obsidian, Dialogs are stubbed.
  const src = path.join(base, 'obsidian')
  await mkdir(path.join(src, 'Journal'), { recursive: true })
  await mkdir(path.join(src, '.obsidian'), { recursive: true })
  await writeFile(path.join(src, '.obsidian/daily-notes.json'), '{"folder":"Journal"}')
  await writeFile(path.join(src, 'Journal/2024-02-29.md'), 'leap [[Idea?]]')
  await writeFile(path.join(src, 'pic.png'), Buffer.from([1, 2, 3]))
  // Obsidian's own list of vaults is found, and importing goes through the dialog.
  const known = path.join(await e.app.evaluate(({ app }) => app.getPath('appData')), 'obsidian')
  await mkdir(known, { recursive: true })
  await writeFile(
    path.join(known, 'obsidian.json'),
    JSON.stringify({ vaults: { a: { path: src, ts: 1 }, b: { path: '/gone', ts: 2 } } }),
  )
  await e.page.keyboard.press('Control+,')
  await e.page.click('.settings nav >> text="Vault"')
  await e.page.click('.settings >> text="Import…"')
  await e.page.waitForSelector('.import .vault')
  await shot(e.page, 'import')
  assert.equal(await e.page.locator('.import .vault').count(), 1)
  await e.page.click('.import .vault')
  await until('import', async () => (await e.page.innerText('.import')).includes('Imported 2 files'))
  await shot(e.page, 'imported')
  await e.page.click('.import >> text="Done"')
  assert.equal((await call(e.page, 'importFolder', src)).skipped, 2)
  // There's already a daily note here, so its folder stays in use.
  assert.equal((await call(e.page, 'getSettings')).dailyFolder, 'daily_notes')
  await e.app.evaluate(({ dialog }, p) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] })
  }, base)
  const out = await call(e.page, 'export', { scope: { kind: 'vault' }, format: 'markdown', standardLinks: false })
  assert.equal(await readFile(path.join(out.path, 'Journal/2024-02-29.md'), 'utf8'), 'leap [[Idea?]]')

  // The window can't reach the network at all.
  assert.equal(
    await e.page.evaluate(() =>
      fetch('http://127.0.0.1:18333/').then(
        () => 'reached',
        () => 'blocked',
      ),
    ),
    'blocked',
  )
  await e.close()
}

async function exporting() {
  const d = await launch('exporting')
  const { page } = d
  await create(d)
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  )
  await page.evaluate(async (b) => window.bridge.call('attach', ['dot.png', new Uint8Array(b)]), [...png])
  await call(page, 'createNote', 'Sample.md', SAMPLE)
  await call(page, 'createNote', 'plots/Garden plan.md', 'Back to [[Sample#Heading one]]')
  const out = path.join(base, 'exports')
  await mkdir(out)
  const saveTo = (name) =>
    d.app.evaluate(
      ({ dialog }, p) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath: p })
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] })
      },
      path.join(out, name),
    )
  const run = async (name, format, scope = { kind: 'vault' }) => {
    await saveTo(name)
    return (await call(page, 'export', { scope, format, standardLinks: true })).path
  }
  const site = await run('', 'html')
  assert.match(await readFile(path.join(site, 'index.html'), 'utf8'), /href="plots\/Garden%20plan.html"/)
  assert.match(await readFile(path.join(site, 'Sample.html'), 'utf8'), /<img src="attachments\/dot.png"/)
  const one = await readFile(await run('one', 'html', { kind: 'note', path: 'Sample.md' }), 'utf8')
  assert.match(one, /<img src="data:image\/png;base64/)
  for (const [f, magic] of [
    ['pdf', '%PDF-'],
    ['docx', 'PK'],
    ['json', '{'],
    ['markdown-zip', 'PK'],
    ['backup', 'PK'],
  ]) {
    const data = await readFile(await run(`all-${f}`, f))
    assert(data.subarray(0, magic.length).toString() === magic && data.length > 500, f)
    if (f === 'backup') assert(!data.toString('latin1').includes('Sample'), 'the backup is encrypted')
    if (process.env.SHOTS)
      await writeFile(
        path.join(process.env.SHOTS, `export.${{ 'markdown-zip': 'zip', backup: 'backup.zip' }[f] ?? f}`),
        data,
      )
  }
  // An archive of plain files that opens without the app.
  await page.keyboard.press('Control+,')
  await page.click('.settings nav >> text="Vault"')
  await page.click('.settings >> text="Export…"')
  await saveTo('all.7z')
  await page.click('.export >> text="Encrypted archive"')
  const fields = page.locator('.export input[type=password]')
  await fields.nth(0).fill('archive pass é')
  await fields.nth(1).fill('different')
  await page.click('.export button.primary')
  await until('mismatch noticed', async () => (await page.innerText('.export')).includes('don’t match'))
  await fields.nth(1).fill('archive pass é')
  await page.click('.export button.primary')
  await until('archive', async () => (await page.innerText('.export')).includes('Exported 2 notes'))
  await shot(page, 'export-7z')
  await page.click('.export >> text="Done"')
  const archive = path.join(out, 'all.7z')
  assert(
    !/Sample|Garden/.test((await readFile(archive)).toString('utf16le') + (await readFile(archive)).toString('latin1')),
  )
  const seven = spawnSync('7z', ['x', '-so', '-parchive pass é', archive, 'vault/Sample.md'])
  if (seven.error) console.log('  7z isn’t installed, so the archive wasn’t opened')
  else assert.equal(seven.stdout.toString(), SAMPLE, seven.stderr.toString())
  const leftovers = [...(await everyFile(d.home)), ...(await everyFile(d.config))].filter(([, x]) =>
    /first point that is long/.test(x.toString('latin1')),
  )
  assert.deepEqual(
    leftovers.map(([p]) => p),
    [],
    'exports leave nothing readable behind',
  )

  // The dialog, then themes.
  // Notes closing while the window changes size mustn't raise errors (checked at the end).
  for (let i = 0; i < 6; i++) {
    await page.setViewportSize({ width: 1240 - (i % 2) * 90, height: 860 })
    await openNote(page, i % 2 ? 'Sample' : 'Garden plan')
  }
  await page.setViewportSize({ width: 1240, height: 860 })
  await openNote(page, 'Sample')
  await page.click('button[aria-label="Note actions"]')
  await page.click('.menu >> text=Export…')
  await shot(page, 'export')
  await saveTo('from-dialog.html')
  await page.click('.export >> text="Web page"')
  await page.click('.export button.primary')
  await until('export finished', async () => (await page.innerText('.export')).includes('Exported 1 note'))
  await page.click('.export >> text=Done')

  await page.keyboard.press('Control+,')
  await page.click('.modes >> text="Dark"')
  await page.click('.theme >> text="Blueprint"')
  const css = (v) => page.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), v)
  assert.equal(await css('--paper'), '#14304f')
  await shot(page, 'theme-blueprint')
  await page.click('text=/^Copy Blueprint and edit/')
  await page.locator('.theme-editor input[type=color]').first().fill('#301030')
  assert.equal(await css('--paper'), '#301030')
  await page.click('.accents .dot >> nth=3')
  await page.fill('.pane textarea', '.today-button { text-transform: uppercase }')
  await page.click('text=Apply CSS')
  await shot(page, 'theme-custom')
  await page.waitForTimeout(400)
  await page.keyboard.press('Escape')
  await page.click('.modal .pane', { timeout: 300 }).catch(() => {})
  assert.deepEqual(d.errors, [])
  await d.close()
  const e = await launch('exporting')
  await unlock(e)
  const s = await call(e.page, 'getSettings')
  assert.equal(s.customThemes[0].paper, '#301030')
  assert.equal(
    await e.page.evaluate(() => getComputedStyle(document.querySelector('.today-button')).textTransform),
    'uppercase',
  )
  await e.page.keyboard.press('Control+Alt+,')
  await until('custom CSS removed', async () => (await call(e.page, 'getSettings')).customCss === '')
  await e.close()
}

async function syncing() {
  const cfg = {
    endpoint: process.env.S3_ENDPOINT,
    region: 'us-east-1',
    bucket: `test-${Date.now()}`,
    prefix: 'my notes/ünï',
    accessKeyId: process.env.S3_KEY ?? 'testkey',
    secretAccessKey: process.env.S3_SECRET ?? 'testsecret',
  }
  const { AwsClient } = await import('aws4fetch')
  await new AwsClient({ ...cfg, service: 's3' }).fetch(`${cfg.endpoint}/${cfg.bucket}`, { method: 'PUT' })

  const [a, b] = await Promise.all([launch('sync-a'), launch('sync-b')])
  await create(a)
  await assert.rejects(call(a.page, 'connectSync', { ...cfg, secretAccessKey: 'nope' }), /secret key/)
  await assert.rejects(call(a.page, 'connectSync', { ...cfg, bucket: 'missing-bucket' }), /exist/)
  await a.page.click('.cm-content')
  await a.page.keyboard.type('From A')
  await call(a.page, 'createNote', 'Shared.md', 'top\n\nmiddle\n\nbottom')
  for (let i = 0; i < 40; i++) await call(a.page, 'createNote', `bulk/${i}.md`, `note ${i}`)
  await a.page.waitForTimeout(1100)
  await call(a.page, 'connectSync', cfg)
  await call(a.page, 'syncNow')
  await a.page.keyboard.press('Control+,')
  await a.page.click('.settings nav >> text="Sync"')
  await a.page.waitForTimeout(150)
  await shot(a.page, 'settings-sync-on')
  await a.page.keyboard.press('Escape')

  // Set up the second device through its own screen.
  await b.page.click('text=Get from S3')
  await shot(b.page, 'clone')
  const fields = b.page.locator('.s3-form input')
  for (const [i, k] of ['endpoint', 'region', 'bucket', 'prefix', 'accessKeyId', 'secretAccessKey'].entries())
    await fields.nth(i).fill(cfg[k])
  await b.page.fill('#folder', b.vault)
  await b.page.locator('input[type=password]').last().fill('wrong password')
  await b.page.click('button.primary')
  await until('refusal', async () => (await b.page.innerText('.error')).includes('doesn’t open'))
  await b.page.locator('input[type=password]').last().fill(PASSWORD)
  await b.page.click('button.primary')
  await b.page.waitForSelector('.shell')
  assert.equal((await call(b.page, 'list')).filter((f) => f.path.startsWith('bulk/')).length, 40)
  // It opens at the note A was in.
  await until('same place', async () => (await editorText(b.page)) === 'From A')

  // Both edit one open note at the same time; both see both edits.
  await Promise.all([openNote(a.page, 'Shared'), openNote(b.page, 'Shared')])
  for (const d of [a, b]) await d.page.click('.cm-content')
  await a.page.keyboard.press('Control+Home')
  await a.page.keyboard.type('A was here. ')
  await b.page.keyboard.press('Control+End')
  await b.page.keyboard.type(' B was here.')
  await until(
    'both edits on both devices',
    async () => {
      await Promise.all([a, b].map((d) => call(d.page, 'syncNow').catch(() => {})))
      const [x, y] = await Promise.all([editorText(a.page), editorText(b.page)])
      return x === y && x === 'A was here. top\n\nmiddle\n\nbottom B was here.'
    },
    25_000,
  )

  // Edits left at quit time are uploaded on the way out.
  await a.page.keyboard.type('Bye. ')
  await a.close()
  await until('last edit from A', async () => {
    await call(b.page, 'syncNow').catch(() => {})
    return (await editorText(b.page)).startsWith('A was here. Bye. ')
  })
  assert.equal((await call(b.page, 'devices')).length, 2)
  assert.deepEqual([...a.errors, ...b.errors], [])

  // Unlocking on A returns to the note B was last in.
  await openNote(b.page, 'bulk/7')
  await b.close()
  const a2 = await launch('sync-a')
  await unlock(a2)
  await until('the note B left open', async () => (await a2.page.locator('.where').innerText()) === 'bulk/7.md')
  await a2.close()
}

const all = { editing, secrecy, exporting, ...(process.env.S3_ENDPOINT ? { syncing } : {}) }
if (!process.env.S3_ENDPOINT) console.log('Skipping sync: S3_ENDPOINT isn’t set.')
const results = await Promise.all(
  Object.entries(all).map(async ([name, fn]) => {
    const t = Date.now()
    try {
      await fn()
      console.log(`✓ ${name} (${((Date.now() - t) / 1000).toFixed(1)}s)`)
      return true
    } catch (e) {
      console.log(`✗ ${name}\n${e.stack}`)
      return false
    }
  }),
)
await cleanup()
process.exit(results.every(Boolean) ? 0 : 1)
