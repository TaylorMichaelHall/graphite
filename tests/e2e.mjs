// Drives the real app. Set S3_ENDPOINT (plus S3_KEY, S3_SECRET) to include sync,
// APP to test a packaged build, and SHOTS to a folder to keep screenshots.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { base, cleanup, editorText, everyFile, launch as start } from './driver.mjs'
import { pdf, wav } from './samples.mjs'

const PASSWORD = 'correct horse battery'
const NEW_PASSWORD = 'staple instead of battery'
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
async function unlock(d, password = PASSWORD) {
  await d.page.waitForSelector('form.unlock')
  await d.page.fill('input[type=password]', password)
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
/** Locking ends the window's process, sometimes before the key press is reported back. */
const lock = (page) =>
  page.keyboard.press('Control+l').catch((e) => {
    if (!/crashed|closed/.test(e.message)) throw e
  })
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
  const first = page.locator('input[type=password]').nth(0)
  await first.fill('password123')
  await page.waitForSelector('.weak >> text=commonly used')
  await shot(page, 'create-weak')
  await first.fill(PASSWORD)
  await page.waitForSelector('.weak', { state: 'detached' })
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
  await page.click('.menu >> text="Move to trash"')
  await page.waitForSelector('.blank')
  await shot(page, 'undo')
  await page.click('.toast >> text="Undo"')
  await until('undone', async () => (await editorText(page)).includes('Runner'))
  await page.click('button[aria-label="Note actions"]')
  await page.click('.menu >> text="Move to trash"')
  await page.waitForSelector('.blank')
  await page.keyboard.press('Control+,')
  assert.match(await page.innerText('.settings nav small'), /^Graphite \d+\.\d+\.\d+$/)
  for (const t of ['Appearance', 'Writing', 'Daily notes', 'Sync', 'Vault']) {
    await page.click(`.settings nav >> text="${t}"`)
    await page.waitForTimeout(80)
    await shot(page, `settings-${t.split(' ')[0].toLowerCase()}`)
  }
  await page.keyboard.press('Escape')
  await page.click('.trash-row')
  await page.click('.trash [role=option]')
  await until('preview', async () => (await page.innerText('.trash pre')).includes('Runner'))
  await shot(page, 'trash')
  await page.click('.modal >> text="Restore"')
  await until('restore', async () => (await text(page, 'Allotment.md')).includes('Runner'))
  await page.keyboard.press('Escape')

  // Pasting a picture whose name is taken in another folder still shows the new one.
  await call(page, 'createNote', 'trip/leaf.png', '')
  await call(page, 'createNote', 'Leaves.md', '![[trip/leaf.png]]\n')
  await until('listed', () => page.locator('.tree .row', { hasText: 'Leaves' }).count())
  await openNote(page, 'Leaves')
  await page.evaluate(
    async (b) => {
      const el = document.querySelector('.cm-content')
      const dataTransfer = new DataTransfer()
      dataTransfer.items.add(new File([new Uint8Array(b)], 'leaf.png', { type: 'image/png' }))
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dataTransfer, bubbles: true, cancelable: true }))
    },
    [...png],
  )
  await until('pasted', async () => (await editorText(page)).includes('![[leaf 2.png]]'))

  // Media no note uses.
  await page.evaluate(async (b) => window.bridge.call('attach', ['spare.png', new Uint8Array(b)]), [...png])
  await page.keyboard.press('Control+,')
  await page.click('.settings nav >> text="Vault"')
  await page.click('.setting >> text="Review…"')
  await page.waitForSelector('.trash [role=option]')
  // Rows are drawn once they're in view, and have no innerText before that.
  assert.deepEqual(await page.locator('.trash [role=option] strong').allTextContents(), ['spare.png'])
  await page.click('.trash [role=option]')
  await until('picture', () => page.evaluate(() => document.querySelector('.picture-preview img')?.naturalWidth === 1))
  await shot(page, 'unused')
  await page.click('.modal >> text="Move to trash"')
  await page.waitForSelector('text=/^Every picture/')
  assert((await call(page, 'deleted')).some((d) => d.path === 'attachments/spare.png'))
  await call(page, 'erase', ['attachments/spare.png'])
  await page.click('.modal >> text="Close"')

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

const MARKED = `---
tags: [garden, work/ideas]
---
Some text with a footnote[^1], another[^why], a missing one[^gone] and one written here^[Like *this*].

> [!tip] Water in the **morning**
> The soil keeps more of it.
>
> - less is lost
> - see [[Marked]]

> [!warning]- Closed to begin with
> The hidden part.
>
> More that is hidden.

> [!example]
> No title of its own.
>
> > [!bug] One inside another
> > Deeper still.

> An ordinary quote

A line about #work/ideas and \`#not-a-tag\`.

[^1]: The first note.
[^why]: Because it was **raining**.

The end`

async function marking() {
  const d = await launch('marking')
  const { page } = d
  await create(d)
  await call(page, 'createNote', 'Marked.md', MARKED)
  await call(page, 'createNote', 'Shop.md', 'the #workshop floor')
  await call(page, 'createNote', 'Plan.md', 'a #work day, #errands')
  await page.waitForTimeout(150)
  await openNote(page, 'Marked')
  const line = (t) => page.locator('.cm-line', { hasText: t })
  const shown = () => page.innerText('.cm-content')
  const cursor = () =>
    page.evaluate(() => {
      const c = document.querySelector('.cm-content')
      const { state } = (c.cmTile ?? c.cmView).view
      return state.doc.lineAt(state.selection.main.head).text
    })

  // Callouts are drawn in place of what was typed.
  await line('The end').click()
  await page.waitForSelector('.cm-callout-head')
  for (const raw of ['[!', '[^', '^[', '> ', '**']) assert(!(await shown()).includes(raw), `“${raw}” should be hidden`)
  assert((await shown()).includes('Example'), 'a callout without a title is named after its type')
  assert.equal(await page.locator('.cm-callout.first').count(), 3)
  await shot(page, 'marked')

  // Closed ones open and close without changing the note.
  assert(!(await shown()).includes('hidden part'))
  const fold = page.locator('.cm-callout-head button')
  await fold.click()
  await until('opened', async () => (await shown()).includes('More that is hidden'))
  await line('hidden part').click()
  await fold.click()
  await until('closed', async () => !(await shown()).includes('hidden part'))
  await fold.click()
  await until('opened again', async () => (await shown()).includes('hidden part'))
  await fold.click()
  await until('closed again', async () => !(await shown()).includes('hidden part'))
  assert.equal(await editorText(page), MARKED)
  await line('Water in the').click()
  assert((await shown()).includes('[!tip]'), 'the type shows while its line is edited')

  // Footnotes lead to each other.
  await line('The end').click()
  assert.equal(await page.locator('.cm-footnote-ref.unresolved').count(), 1)
  await page.locator('[data-note=why]').click()
  assert.equal(await cursor(), '[^why]: Because it was **raining**.')
  await line('The end').click()
  await page.locator('[data-ref=why]').click()
  assert.match(await cursor(), /^Some text/)

  // Tags are offered while typing. Enter still ends the line unless one was chosen.
  const popup = page.locator('.cm-tooltip-autocomplete')
  await page.keyboard.press('Control+End')
  await page.keyboard.type('\n#errands')
  await page.waitForTimeout(400)
  assert.equal(await popup.count(), 0, 'nothing is offered for a tag that is already whole')
  await page.keyboard.type(' #wo')
  await until('half a tag saved', async () => (await text(page, 'Marked.md')).endsWith(' #wo'))
  await page.keyboard.type('r')
  await popup.waitFor()
  await shot(page, 'tag-complete')
  await page.waitForTimeout(100)
  await page.keyboard.press('Enter')
  await page.keyboard.type('#err')
  await popup.waitFor()
  await page.waitForTimeout(100)
  await page.keyboard.press('Tab')
  await page.keyboard.type(' #wor')
  await popup.waitFor()
  await page.waitForTimeout(100)
  await page.keyboard.press('ArrowDown')
  const second = await page.locator('.cm-tooltip-autocomplete [aria-selected] .cm-completionLabel').innerText()
  await page.keyboard.press('Enter')
  assert.equal(await editorText(page), `${MARKED}\n#errands #wor\n#errands #${second}`)
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await page.keyboard.type('> [!dan')
  await popup.waitFor()
  await page.waitForTimeout(100)
  await page.keyboard.press('Enter')
  await page.keyboard.type('Hot')
  assert.match(await editorText(page), /\n> \[!danger\] Hot$/)
  await page.keyboard.press('Control+z')

  // The tag list leads to a search for exactly that tag.
  await page.click('button[aria-label="Tags"]')
  await page.waitForSelector('.tag-name')
  const list = (await page.locator('.palette [role=option]').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim())
  assert(
    list.includes('#work 2 notes') && list.includes('#ideas 1 note') && list.includes('#workshop 1 note'),
    list.join(),
  )
  assert(!list.some((t) => t.startsWith('#wo ')), 'what was just typed counts, not what it was before')
  await shot(page, 'tags')
  await page.keyboard.type('garden')
  await page.keyboard.press('Enter')
  await until('one result', async () => (await page.locator('.snippet mark').count()) > 0)
  assert.equal(await page.inputValue('.palette input'), '#garden')
  await page.fill('.palette input', '#work')
  await until('only that tag, and those under it', async () => {
    const lines = await page.locator('.palette [role=option]').allInnerTexts()
    return (
      lines.includes('a #work day, #errands') &&
      lines.includes('tags: [garden, work/ideas]') &&
      !lines.join().includes('shop')
    )
  })
  await shot(page, 'tag-search')
  await page.keyboard.press('Escape')
  await page.locator('.cm-props .cm-tag', { hasText: 'garden' }).click()
  await until('searching from a property', async () => (await page.inputValue('.palette input')) === '#garden')
  await page.keyboard.press('Escape')

  await call(page, 'setSettings', { theme: 'dark' })
  await line('The end').click()
  await page.locator('.cm-scroller').evaluate((e) => e.scrollTo(0, 0))
  await page.waitForTimeout(200)
  await shot(page, 'marked-dark')
  assert.deepEqual(d.errors, [])
  await d.close()
}

const LONG = `---
tags: garden
---
Before any heading.

# Spring

Spring text.

## Sowing **beans** and [[Marked|peas]]

Sow them.

- pots
    - small
        - tiny
    - large
- trays

## Planting

| a | b |
|---|---|
| 1 | 2 |

# Summer

\`\`\`sh
# not a heading
\`\`\`

> # Nor this

${'A long summer paragraph.\n\n'.repeat(40)}### Watering

Every day.

# Autumn

The last line.`

async function folding() {
  const d = await launch('folding')
  const { page } = d
  await create(d)
  await call(page, 'createNote', 'Long.md', LONG)
  await call(page, 'createNote', 'Other.md', 'Nothing to list')
  await page.waitForTimeout(150)
  await openNote(page, 'Long')
  const line = (t) => page.locator('.cm-line', { hasText: t })
  const shown = () => page.innerText('.cm-content')
  const arrow = (t) => line(t).first().locator('.cm-fold button')
  const current = () => page.locator('.outline [aria-current]').innerText()

  // The outline follows the cursor, the scrolling and what's typed.
  await page.keyboard.press('Control+Shift+O')
  await page.waitForSelector('.outline > button')
  const listed = () => page.locator('.outline > button').allInnerTexts()
  const TITLES = ['Spring', 'Sowing beans and peas', 'Planting', 'Summer', 'Watering', 'Autumn']
  assert.deepEqual(await listed(), TITLES)
  await page.click('.outline >> text="Planting"')
  await until('at Planting', async () => (await current()) === 'Planting')
  await until('ready to edit it', async () => (await shown()).includes('## Planting'))
  await shot(page, 'outline')
  await page.locator('.note').evaluate((e) => e.scrollTo(0, 1200))
  await until('scrolled to Summer', async () => (await current()) === 'Summer')
  await page.click('.outline >> text="Autumn"')
  await until('at Autumn', async () => (await current()) === 'Autumn')
  await page.keyboard.press('End')
  await page.keyboard.type(' days')
  await until('a renamed heading', async () => (await listed()).at(-1) === 'Autumn days')
  for (let i = 0; i < 5; i++) await page.keyboard.press('Backspace')

  // Folding with the arrows. The note itself doesn't change.
  await page.waitForTimeout(100)
  await page.locator('.note').evaluate((e) => e.scrollTo(0, 0))
  await line('Sow them').click()
  await arrow('Sowing').click()
  await until('folded', async () => !(await shown()).includes('Sow them'))
  assert((await shown()).includes('Planting'))
  await arrow('Spring').click()
  await until('folded around it', async () => !(await shown()).includes('Planting'))
  await arrow('Spring').click()
  await until('opened', async () => (await shown()).includes('Planting'))
  assert(!(await shown()).includes('Sow them'), 'one folded inside stays folded')
  await page.click('.cm-folded')
  await until('opened by its dots', async () => (await shown()).includes('Sow them'))
  await arrow('pots').click()
  await until('list folded', async () => !(await shown()).includes('small'))
  assert((await shown()).includes('trays'))
  // A section that ends in a table.
  await arrow('Planting').click()
  await until('table folded', async () => (await page.locator('.cm-table').count()) === 0)
  await line('Spring text').hover()
  await shot(page, 'folded')
  assert.equal(await editorText(page), LONG)

  // What's folded is remembered, also under a new name.
  await openNote(page, 'Other')
  await page.waitForSelector('.outline p')
  await openNote(page, 'Long')
  await until('still folded', async () => (await page.locator('.cm-folded').count()) === 2)
  await page.fill('.title textarea', 'Longer')
  await page.keyboard.press('Enter')
  await until('renamed', async () => (await page.locator('.where').innerText()) === 'Longer.md')
  await openNote(page, 'Other')
  await openNote(page, 'Longer')
  await until('still folded once renamed', async () => (await page.locator('.cm-folded').count()) === 2)

  // Going to something folded opens it.
  await arrow('Spring').click()
  await page.click('.outline >> text="Planting"')
  await until('found', async () => (await shown()).includes('Planting'))

  // The keyboard: this section, everything, and writing under a folded heading.
  await page.keyboard.press('Control+Alt+]')
  await until('all open', async () => (await page.locator('.cm-folded').count()) === 0)
  await page.keyboard.press('Control+Shift+{')
  await until('this one folded', async () => (await page.locator('.cm-folded').count()) === 1)
  await page.keyboard.press('Control+Shift+{')
  await until('then the one around it', async () => !(await shown()).includes('Planting'))
  await page.keyboard.press('Control+Shift+}')
  await until('and open again', async () => (await shown()).includes('Planting'))
  await page.keyboard.press('Control+Alt+[')
  await until('all folded', async () => !/Spring text|Every day|last line|Planting/.test(await shown()))
  await shot(page, 'folded-all')
  assert.equal(await editorText(page), LONG)
  await page.click('.outline >> text="Autumn"')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Leaves')
  await until('open to write in', async () => (await shown()).includes('The last line'))
  assert.equal(await editorText(page), LONG.replace('# Autumn', '# Autumn\nLeaves'))
  await page.keyboard.press('Control+z')
  await page.keyboard.press('Control+z')

  // Searching in the note finds folded text too.
  await page.keyboard.press('Control+Alt+[')
  await page.keyboard.press('Control+f')
  await page.keyboard.type('Every day')
  await page.keyboard.press('Enter')
  await until('found inside a fold', async () => (await shown()).includes('Every day'))
  await page.keyboard.press('Escape')

  // Locking and unlocking keeps the panel and the folds.
  await until('something still folded', async () => (await page.locator('.cm-folded').count()) > 0)
  const saved = await page.locator('.cm-folded').count()
  await page.evaluate(() => window.dispatchEvent(new Event('blur')))
  await call(page, 'setSettings', { theme: 'dark' })
  await page.locator('.note').evaluate((e) => e.scrollTo(0, 0))
  await page.waitForTimeout(200)
  await shot(page, 'outline-dark')
  await openNote(page, 'Other')
  await until('folds saved', async () => {
    const w = await call(page, 'getWorkspace')
    return w.outline === true && w.folds['Longer.md']?.length >= saved && !w.folds['Long.md']
  })

  // A huge note is listed to its end.
  await call(page, 'createNote', 'Huge.md', `${'# H\n\nSome *text* here.\n\n'.repeat(12_000)}# Very last`)
  await page.waitForSelector('.tree >> text="Huge"')
  await openNote(page, 'Huge')
  await until(
    'the end of a huge note',
    async () => (await page.locator('.outline > button').last().innerText()) === 'Very last',
  )
  assert.deepEqual(d.errors, [])
  await d.close()
}

async function tabbing() {
  const d = await launch('tabbing')
  const { page } = d
  await create(d)
  const LONG_NOTE = `See [[Beta]].\n\n${'A paragraph.\n\n'.repeat(150)}The end`
  await call(page, 'createNote', 'Alpha.md', LONG_NOTE)
  await call(page, 'createNote', 'Beta.md', 'beta text')
  await call(page, 'createNote', 'Gamma.md', 'gamma text')
  await call(page, 'createNote', 'sub/Delta.md', 'delta text about pears')
  await page.waitForSelector('.tree >> text="Gamma"')
  const row = (p) => page.locator(`.tree [data-key="${p}"]`)
  const names = async () => (await page.locator('.tab').allInnerTexts()).map((t) => t.trim())
  const on = () => page.locator('.tab.on').innerText()
  const where = () => page.locator('.where').innerText()
  const shown = () => page.locator('.page:not([hidden]) .cm-content')
  /** The text in the visible editor, whichever tab it's in. */
  const doc = () => shown().evaluate((c) => (c.cmTile ?? c.cmView).view.state.doc.toString())
  const is = (list, active) =>
    until(`tabs ${list}, ${active}`, async () => (await names()).join() === list && (await on()) === active)

  // One note, no tab bar. A middle click in the file list adds a tab.
  await openNote(page, 'Alpha')
  assert.equal(await page.locator('.tab').count(), 0)
  await row('Beta.md').click({ button: 'middle' })
  await is('Alpha,Beta', 'Beta')
  await until('Beta', async () => (await doc()) === 'beta text')
  await row('Gamma.md').click({ button: 'right' })
  await page.click('.menu >> text="Open in new tab"')
  await is('Alpha,Beta,Gamma', 'Gamma')

  // Undo, the cursor and the scroll position survive a trip to another tab.
  await page.click('.tab >> text="Alpha"')
  await until('Alpha', async () => (await doc()) === LONG_NOTE)
  await until('focus follows', () =>
    page.evaluate(() => document.activeElement.closest('.page:not([hidden]) .cm-content')),
  )
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' of it')
  const scroll = () => page.locator('.page:not([hidden]) .note').evaluate((e) => e.scrollTop)
  await until('scrolled', async () => (await scroll()) > 1000)
  await page.waitForTimeout(100)
  const top = await scroll()
  await page.keyboard.press('Control+Tab')
  await is('Alpha,Beta,Gamma', 'Beta')
  await until('saved on leaving', async () => (await text(page, 'Alpha.md')).endsWith('The end of it'))
  await page.keyboard.press('Control+End')
  await page.keyboard.type('!')
  await page.keyboard.press('Control+Shift+Tab')
  await is('Alpha,Beta,Gamma', 'Alpha')
  await until('same place', async () => Math.abs((await scroll()) - top) < 3)
  await page.keyboard.type('.')
  assert((await doc()).endsWith('The end of it.'), 'same cursor')
  for (let i = 0; i < 3; i++) await page.keyboard.press('Control+z')
  await until('undone', async () => (await doc()) === LONG_NOTE)
  await until('only the note being written in changes', async () => (await text(page, 'Beta.md')) === 'beta text!')
  await shot(page, 'tabs')

  // Links: Ctrl+click opens a tab, or goes to the one there is. A plain click stays in this tab.
  await page.keyboard.press('Control+Home')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Control+2')
  await page.keyboard.press('Control+w')
  await is('Alpha,Gamma', 'Gamma')
  await page.click('.tab >> text="Alpha"')
  await shown()
    .locator('.cm-wikilink')
    .click({ modifiers: ['Control'] })
  await is('Alpha,Beta,Gamma', 'Beta')
  await page.click('.tab >> text="Alpha"')
  await shown().locator('.cm-wikilink').click({ button: 'middle' })
  await is('Alpha,Beta,Gamma', 'Beta')
  await page.keyboard.press('Control+w')
  await page.keyboard.press('Control+1')
  await shown().locator('.cm-wikilink').click()
  await is('Beta,Gamma', 'Beta')
  await page.keyboard.press('Alt+ArrowLeft')
  await is('Alpha,Gamma', 'Alpha')
  await page.keyboard.press('Control+Shift+T')
  await is('Alpha,Beta,Gamma', 'Beta')

  // Search and quick open: Ctrl+Enter for a new tab, and a match in an open note is gone to there.
  await page.keyboard.press('Control+Shift+F')
  await page.keyboard.type('pears')
  await page.waitForSelector('.snippet mark')
  await page.keyboard.press('Control+Enter')
  await is('Alpha,Beta,Delta,Gamma', 'Delta')
  await page.keyboard.press('Control+Shift+F')
  await page.keyboard.type('"the end"')
  await page.waitForSelector('.snippet mark')
  await page.keyboard.press('Enter')
  await is('Alpha,Beta,Delta,Gamma', 'Alpha')
  await until('at the match', async () => (await scroll()) > 1000)
  assert(await shown().locator('.cm-line', { hasText: 'The end' }).isVisible())
  await page.click('button[aria-label="New tab"]')
  await page.waitForSelector('dialog[open]')
  await shot(page, 'tab-new')
  await page.keyboard.type('Gam')
  await page.waitForTimeout(80)
  await page.keyboard.press('Enter')
  await is('Alpha,Beta,Delta,Gamma', 'Gamma')

  // Dragging one along.
  const box = async (t) => page.locator('.tab', { hasText: t }).boundingBox()
  const from = await box('Gamma')
  const to = await box('Alpha')
  await page.mouse.move(from.x + 30, from.y + 12)
  await page.mouse.down()
  await page.mouse.move(to.x + 20, to.y + 12, { steps: 25 })
  await page.mouse.up()
  await is('Gamma,Alpha,Beta,Delta', 'Gamma')

  // Renaming, moving and deleting reach every tab, also one with unsaved typing.
  await page.click('.tab >> text="Delta"')
  await shown().click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type(', and plums')
  await page.click('.tab >> text="Gamma"')
  await row('sub/').click({ button: 'right' })
  await page.click('.menu >> text="Rename or move"')
  await page.fill('.small input', 'fruit')
  await page.click('.small >> text="Rename"')
  await until('moved', async () => (await text(page, 'fruit/Delta.md')) === 'delta text about pears, and plums')
  await page.click('.tab >> text="Delta"')
  await until('its tab followed', async () => (await where()) === 'fruit/Delta.md')
  await page.keyboard.press('Control+End')
  await page.keyboard.type('.')
  await until('and still saves', async () => (await text(page, 'fruit/Delta.md')).endsWith('plums.'))
  await row('Beta.md').click({ button: 'right' })
  await page.click('.menu >> text="Move to trash"')
  await is('Gamma,Alpha,Delta', 'Delta')
  await page.click('button[aria-label="Note actions"]')
  await page.click('.menu >> text="Move to trash"')
  await is('Gamma,Alpha', 'Alpha')
  await page.click('.toast >> text="Undo"')
  await is('Gamma,Alpha,Delta', 'Delta')

  // A note changed or removed from elsewhere while its tab is in the background.
  const g = await call(page, 'readText', 'Gamma.md')
  await call(page, 'saveText', 'Gamma.md', 'gamma from elsewhere', g.blob)
  await page.click('.tab >> text="Gamma"')
  await until('picked up', async () => (await doc()) === 'gamma from elsewhere')
  await call(page, 'remove', ['Alpha.md'])
  await is('Gamma,Delta', 'Gamma')

  // A day with nothing written has a tab too, and today isn't opened twice.
  await page.keyboard.press('Control+n')
  await until('naming', async () => /^Untitled/.test(await on()))
  await page.keyboard.type('Epsilon')
  await page.keyboard.press('Enter')
  await is('Epsilon,Delta', 'Epsilon')
  await page.locator('.day.today').click({ modifiers: ['Control'] })
  await until('today', async () => (await names()).length === 3)
  const today = await on()
  await page.click('.tab >> text="Delta"')
  await page.keyboard.press('Control+t')
  await until('back to today', async () => (await on()) === today && (await names()).length === 3)
  await call(page, 'setSettings', { theme: 'dark' })
  await page.waitForTimeout(150)
  await shot(page, 'tabs-dark')

  // Everything typed is there after locking, and so are the tabs.
  await page.click('.tab >> text="Epsilon"')
  await shown().click()
  await page.keyboard.type('last words')
  await page.click('.tab >> text="Delta"')
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' Done')
  const pid = await processId(d)
  await inWindow(d, `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', ctrlKey: true, bubbles: true }))`)
  await until(
    'locked',
    async () => (await processId(d)) !== pid && (await inWindow(d, `!!document.querySelector('form.unlock')`)),
  )
  assert.deepEqual(d.errors, [])
  await d.close()

  const again = await start('tabbing', packaged)
  await unlock(again)
  const two = again.page
  const list = async () => (await two.locator('.tab').allInnerTexts()).map((t) => t.trim()).join()
  await until(
    'tabs restored',
    async () => (await list()) === `Epsilon,${today},Delta` || (await list()) === `Epsilon,Delta,${today}`,
  )
  assert.equal(await two.locator('.tab.on').innerText(), 'Delta')
  await until('text kept', async () => (await editorText(two)).endsWith('plums. Done'))
  assert.equal(await two.locator('.cm-content').count(), 1, 'the others wait until they’re looked at')
  assert.equal(await text(two, 'Epsilon.md'), 'last words')

  // Closing the last tab leaves none, without closing the window.
  for (let i = 0; i < 4; i++) await two.keyboard.press('Control+w')
  await two.waitForSelector('.blank')
  assert.deepEqual(again.errors, [])
  await again.close()
}

async function embedding() {
  const d = await launch('embedding')
  const { page } = d
  await create(d)
  const HOST = `The top line.

![[Recipe#Method]]

Words with ![[Recipe]] inside stay a link.

- ![[Short]]

![[#Down here]]

![[Recipe#Nothing]]

# Down here

Text of this very note.

The end`
  await call(
    page,
    'createNote',
    'Recipe.md',
    `Secret intro.\n\n# Method\n\n> [!tip] Warm the **oven**\n\n- [ ] mix\n- see [[Short]] #baking\n\n![[Nested]]\n\n# After\n\nNot shown.`,
  )
  await call(page, 'createNote', 'Short.md', 'A short note.')
  await call(page, 'createNote', 'Nested.md', 'Nested text.\n\n![[Host]]\n\n![[Recipe#Method]]')
  await call(page, 'createNote', 'Host.md', HOST)
  await page.waitForSelector('.tree >> text="Short"')
  await openNote(page, 'Host')
  const body = () => page.locator('.editor > .cm-editor > .cm-scroller > .cm-content')
  const doc = () => body().evaluate((c) => (c.cmTile ?? c.cmView).view.state.doc.toString())
  const line = (t) =>
    page.locator('.editor > .cm-editor > .cm-scroller > .cm-content > .cm-line', { hasText: t }).last()
  const shown = () => body().innerText()
  await line('The end').click()
  await until('embeds', async () =>
    /Warm the oven[\s\S]*Nested text[\s\S]*A short note[\s\S]*Text of this very note/.test(await shown()),
  )
  for (const no of ['Secret intro', 'Not shown', '[!tip]', '![['])
    assert(!(await shown()).includes(no), `“${no}” should be hidden`)
  assert((await shown()).includes('There’s no “Nothing” in this note.'))
  // The note itself, and one already being shown, are links inside it rather than shown again.
  assert.equal(await page.locator('.cm-embed .cm-embed .cm-embed').count(), 0)
  assert.equal(await page.locator('.cm-embed .cm-embed .cm-wikilink').count(), 2)
  const heights = await line('A short note').evaluate((l) => [
    l.offsetHeight,
    l.querySelector('.cm-embed').offsetHeight,
  ])
  assert(heights[0] - heights[1] < 20, `no empty lines around an embed: ${heights}`)
  await page.locator('.note').evaluate((e) => e.scrollTo(0, 0))
  await page.waitForTimeout(100)
  await shot(page, 'embeds')

  // A checkbox in one can't be ticked, and clicking its text goes to the line with the link.
  assert(await page.locator('.cm-embed input[type=checkbox]').isDisabled())
  await page.locator('.cm-embed .cm-line', { hasText: 'A short note' }).click()
  await until('the link shows', async () => (await shown()).includes('![[Short]]'))
  assert((await shown()).includes('A short note.'), 'with the note still under it')
  await page.keyboard.type('!')
  await until('typing goes in the note around it', async () => (await doc()).includes('- ![[Short]]!'))
  await page.keyboard.press('Backspace')
  await until('back', async () => (await doc()) === HOST)

  // They follow changes, in this note and in others.
  await line('Text of this very note').click()
  await page.keyboard.press('End')
  await page.keyboard.type(' More.')
  await until(
    'own part updated',
    async () => (await page.locator('.cm-embed', { hasText: 'Text of this very note. More.' }).count()) === 1,
  )
  const n = await call(page, 'readText', 'Nested.md')
  await call(page, 'saveText', 'Nested.md', 'Changed elsewhere.', n.blob)
  await until('nested one updated', async () => (await shown()).includes('Changed elsewhere.'))
  await call(page, 'rename', [['Short.md', 'Brief.md']])
  await until('renamed', async () => (await doc()).includes('![[Brief]]'))
  await until('still shown', async () => (await shown()).includes('A short note.'))

  // Links and tags in them work, and the title opens the note at that part.
  await page.locator('.cm-embed .cm-tag').click()
  await until('tag search', async () => (await page.inputValue('.palette input')) === '#baking')
  await page.keyboard.press('Escape')
  await page.locator('.cm-embed .cm-wikilink', { hasText: 'Brief' }).click()
  await until('followed', async () => (await page.locator('.where').innerText()) === 'Brief.md')
  await page.keyboard.press('Alt+ArrowLeft')
  await page.waitForSelector('.cm-embed-title')
  await page
    .locator('.cm-embed-title', { hasText: 'Recipe › Method' })
    .first()
    .click({ modifiers: ['Control'] })
  await until('opened in a tab', async () => (await page.locator('.tab.on').innerText()) === 'Recipe')
  await until('at the heading', () =>
    page.evaluate(() => {
      const c = document.querySelector('.page:not([hidden]) .cm-content')
      const { state } = (c.cmTile ?? c.cmView).view
      return state.doc.lineAt(state.selection.main.head).text === '# Method'
    }),
  )

  // Headings are offered while linking to one.
  await page.keyboard.press('Control+w')
  await page.keyboard.press('Control+End')
  await page.keyboard.type('\n![[Recipe#')
  // The list of notes may have opened on the way to the #, and stays until the headings are read.
  await until('headings offered', async () =>
    /Method[\s\S]*After/.test(await page.innerText('.cm-tooltip-autocomplete', { timeout: 500 })),
  )
  await page.waitForTimeout(100)
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await until('completed', async () => (await doc()).endsWith('\n![[Recipe#After]]'))
  await call(page, 'setSettings', { theme: 'dark' })
  await page.locator('.note').evaluate((e) => e.scrollTo(0, 0))
  await page.waitForTimeout(200)
  await shot(page, 'embeds-dark')

  // Code is coloured in many languages, each loaded when it's first needed.
  const CODE = {
    python: 'def f():\n    return "x"',
    rust: 'fn main() { let x = "y"; }',
    sql: "SELECT a FROM b WHERE c = 'd'",
    yaml: 'key: "value"',
    bash: 'if true; then echo "hi"; fi',
    go: 'func main() { return "a" }',
    haskell: 'main = putStrLn "a"',
    toml: 'a = "b"',
  }
  await call(
    page,
    'createNote',
    'Code.md',
    Object.entries(CODE)
      .map(([l, c]) => `\`\`\`${l}\n${c}\n\`\`\``)
      .join('\n\n'),
  )
  await page.waitForSelector('.tree >> text="Code"')
  await openNote(page, 'Code')
  await page.keyboard.press('Control+End')
  for (const [l, c] of Object.entries(CODE)) {
    const string = c.match(/(["']).*?\1/)[0]
    await until(`${l} coloured`, () =>
      page.evaluate((t) => [...document.querySelectorAll('.cm-block span')].some((x) => x.textContent === t), string),
    )
  }
  await shot(page, 'code')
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
  await lock(page) // straight after typing, before autosave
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
  await again.page.waitForSelector('form.unlock')
  // A busy computer can take a moment to put the window on screen, and there's no picture until then.
  await until('window drawn', async () => (await again.page.screenshot()).length > 0)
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
  await call(page, 'createNote', 'Code.md', '```py\ndef f(): pass\n```')
  const code = await readFile(await run('code', 'html', { kind: 'note', path: 'Code.md' }), 'utf8')
  assert.match(code, /<span class="c-keyword">def<\/span>/)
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
  await fields.nth(0).fill('password123')
  await page.waitForSelector('.export .weak')
  await shot(page, 'export-weak')
  await fields.nth(0).fill('archive pass é')
  await page.waitForSelector('.export .weak', { state: 'detached' })
  await fields.nth(1).fill('different')
  await page.click('.export button.primary')
  await until('mismatch noticed', async () => (await page.innerText('.export')).includes('don’t match'))
  await fields.nth(1).fill('archive pass é')
  await page.click('.export button.primary')
  await until('archive', async () => (await page.innerText('.export')).includes('Exported 3 notes'))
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

  // B replaces the key, so A needs the new password to go on syncing.
  await b.page.keyboard.press('Control+,')
  await b.page.click('.settings nav >> text="Vault"')
  await b.page.click('text=Also replace the encryption key')
  const change = b.page.locator('.password input')
  await change.nth(1).fill('password123')
  await b.page.waitForSelector('.password .weak')
  await b.page.locator('.password button').scrollIntoViewIfNeeded()
  await shot(b.page, 'settings-weak')
  for (const [i, p] of ['wrong password', NEW_PASSWORD, NEW_PASSWORD].entries()) await change.nth(i).fill(p)
  await b.page.locator('.password button').scrollIntoViewIfNeeded()
  await shot(b.page, 'settings-key-on')
  await b.page.click('.password button')
  await until('refusal', async () => (await b.page.innerText('.pane .error')).includes('doesn’t open'))
  await change.nth(0).fill(PASSWORD)
  await b.page.click('.password button')
  await b.page.waitForSelector('text=Password and key replaced')
  await b.page.locator('.password').scrollIntoViewIfNeeded()
  await shot(b.page, 'settings-key')
  await call(b.page, 'createNote', 'After.md', 'new key')
  await call(b.page, 'syncNow')
  assert.deepEqual(b.errors, [])
  await b.close()
  let a2 = await launch('sync-a')
  await unlock(a2)
  await until('told about the key', async () => /new key|replaced/.test((await call(a2.page, 'syncStatus')).error))
  assert.ok(!(await call(a2.page, 'list')).some((f) => f.path === 'After.md'))
  await a2.close()
  a2 = await launch('sync-a')
  await unlock(a2, NEW_PASSWORD)
  await until('B’s new note', async () => (await text(a2.page, 'After.md')) === 'new key')
  await until('the note B left open', async () => (await a2.page.locator('.where').innerText()) === 'bulk/7.md')
  await a2.close()
}

async function organizing() {
  const d = await launch('organizing')
  const { page } = d
  await create(d)
  const year = new Date().getFullYear()
  const old = `${year - 1}-03-0`
  for (let i = 1; i <= 5; i++) await call(page, 'createNote', `daily_notes/${old}${i}.md`, `day ${i}`)
  await call(page, 'createNote', `daily_notes/${year - 2}/${year - 2}-06-01.md`, 'long ago')
  await call(page, 'createNote', 'Log.md', `see [[${old}2]]`)
  await call(page, 'createNote', 'stuff/Plan.md', 'plan')
  await call(page, 'createNote', 'Odds.md', 'odds')
  const row = (key) => page.locator(`.tree [data-key="${key}"]`)
  const paths = async () =>
    (await call(page, 'list'))
      .map((f) => f.path)
      .filter((p) => !p.startsWith('.'))
      .sort()
  const has = (what, ...want) =>
    until(what, async () => {
      const now = await paths()
      return want.every((p) => now.includes(p))
    })
  const unfold = async (key) => {
    await row(key).waitFor()
    if ((await row(key).getAttribute('aria-expanded')) === 'false') await row(key).click()
  }
  await unfold('daily_notes/')
  const days = `daily_notes/${year - 2}/`

  // Pick a range, then drag all of it into a folder.
  await row(`daily_notes/${old}4.md`).click()
  await row(`daily_notes/${old}2.md`).click({ modifiers: ['Shift'] })
  assert.equal(await page.locator('.tree .picked').count(), 3)
  await shot(page, 'picked')
  await row(`daily_notes/${old}3.md`).dragTo(row(days))
  await has('range moved', `${days}${old}2.md`, `${days}${old}3.md`, `${days}${old}4.md`, `daily_notes/${old}1.md`)
  assert.equal(await page.locator('.tree .picked').count(), 0)
  // The open note moved too, and is still open as that day.
  await until('open note followed', async () => (await page.innerText('.where')) === `${days}${old}4.md`)
  await page.waitForSelector('.day-title')

  // The calendar finds filed days, and opening one doesn't start a second note.
  const before = (await paths()).length
  await until('filed days shaded', async () => (await page.locator('.day:not(.outside).s1').count()) === 5)
  await page.locator('.day:not(.outside)').nth(1).click()
  await until('filed day opened', async () => (await editorText(page)) === 'day 2')
  await page.click('text="Day after"')
  await until('next filed day', async () => (await editorText(page)) === 'day 3')
  assert.equal((await paths()).length, before)

  // Searching by folder and date.
  await page.keyboard.press('Control+Shift+f')
  await page.keyboard.type('"DÁY 3"')
  await until('found by phrase', async () => (await page.locator('.snippet mark').allInnerTexts()).join() === 'day 3')
  await page.selectOption('.filters [aria-label=Dates]', String(year - 2))
  await page.waitForSelector('text=/^Nothing found.*with these filters/')
  await page.selectOption('.filters [aria-label=Dates]', String(year - 1))
  await page.selectOption('.filters [aria-label=Folder]', 'daily_notes')
  await until('found by year', async () => (await page.locator('.snippet mark').count()) === 1)
  await shot(page, 'search-filters')
  await page.selectOption('.filters [aria-label=Dates]', 'custom')
  await page.fill('.filters [aria-label=From]', `${old}4`)
  await page.waitForSelector('text=/^Nothing found/')
  await page.fill('.filters [aria-label=From]', `${old}3`)
  await until('found by date', async () => (await page.locator('.snippet mark').count()) === 1)
  await shot(page, 'search-dates')
  await page.keyboard.press('Escape')

  // Picking a month from another year.
  const title = page.locator('.calendar .month')
  await title.click()
  const now = String(new Date().getFullYear() - 1)
  assert.equal((await title.innerText()).trim(), now)
  assert.equal(await page.locator('.months .s1').count(), 1)
  await shot(page, 'months')
  await page.click('[aria-label="Previous year"]')
  await page.locator('.months').hover()
  await page.mouse.wheel(0, -120)
  await until('wheel turns years', async () => (await title.innerText()).trim() === String(now - 2))
  await page.mouse.wheel(0, 120)
  await until('and back', async () => (await title.innerText()).trim() === String(now - 1))
  await page.locator('.months button').nth(5).click()
  await until('June', async () => (await title.innerText()).includes('June'))
  assert.equal(await page.locator('.day:not(.outside).s1').count(), 1)
  // By keyboard, across the end of a year.
  await page.keyboard.press('Enter')
  await page.waitForSelector('.months')
  await page.keyboard.press('PageDown')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await until('March', async () => (await title.innerText()).trim() === `March ${Number(now) + 1}`)
  await title.click()
  await page.keyboard.press('Escape')
  await page.waitForSelector('.calendar .grid')

  // Ctrl+click mixes files and folders. Dropping on a file means its folder.
  await row('Odds.md').click()
  await row('stuff/').click({ modifiers: ['Control'] })
  assert.equal(await page.locator('.tree .picked').count(), 2)
  await row('stuff/').dragTo(row(`daily_notes/${old}1.md`))
  await has('mixed move', 'daily_notes/stuff/Plan.md', 'daily_notes/Odds.md')

  // Moving by menu into a folder that doesn't exist yet, then Escape and Delete.
  await row(`daily_notes/${old}1.md`).click()
  await row(`daily_notes/${old}5.md`).click({ modifiers: ['Control'] })
  await row(`daily_notes/${old}5.md`).click({ button: 'right' })
  await page.click('.menu >> text="Move 2 items…"')
  await page.fill('.small input', `daily_notes/${year - 1}`)
  await page.click('.small >> text="Move"')
  await has('moved by menu', `daily_notes/${year - 1}/${old}1.md`, `daily_notes/${year - 1}/${old}5.md`)
  await row('Log.md').click()
  await row('daily_notes/Odds.md').click({ modifiers: ['Control'] })
  await page.keyboard.press('Escape')
  assert.equal(await page.locator('.tree .picked').count(), 0)
  await row('daily_notes/Odds.md').click({ modifiers: ['Control'] })
  await row('daily_notes/stuff/').click({ modifiers: ['Control'] })
  await page.keyboard.press('Delete')
  await until('deleted', async () => !(await paths()).some((p) => /Odds|stuff/.test(p)))
  await page.click('.toast >> text="Undo"')
  await has('undone', 'daily_notes/Odds.md', 'daily_notes/stuff/Plan.md')

  // Dragging onto the trash, then deleting for good.
  await row('daily_notes/Odds.md').dragTo(page.locator('.trash-row'))
  await until('dragged to trash', async () => !(await paths()).includes('daily_notes/Odds.md'))
  await until('counted', async () => (await page.innerText('.trash-row span')) === '1')
  await page.click('.trash-row')
  await page.click('.modal >> text="Empty trash"')
  await page.click('.small >> text="Delete forever"')
  await page.waitForSelector('text=/^The trash is empty/')
  assert.deepEqual(await call(page, 'deleted'), [])
  await page.click('.modal >> text="Close"')

  // Another folder can become the daily one.
  await call(page, 'createNote', 'Journal/2020/2020-02-29.md', 'leap')
  await row('Journal/').click({ button: 'right' })
  await page.click('.menu >> text="Use for daily notes"')
  await until('daily folder changed', async () => (await call(page, 'getSettings')).dailyFolder === 'Journal')

  // Sorting, from the menu in the header.
  const names = () => page.locator('.tree .row .name').allInnerTexts()
  const sortBy = async (label) => {
    await page.click('[aria-label="Sort files"]')
    await page.click(`.menu >> text="${label}"`)
  }
  await page.click('[aria-label="Close all folders"]')
  await until('folders closed', async () => (await page.locator('.tree [aria-expanded=true]').count()) === 0)
  await page.evaluate(async () => {
    for (let i = 1; i <= 300; i++) await window.bridge.call('createNote', [`many/note ${i}.md`, 'x'])
  })
  await call(page, 'createNote', 'Zebra.md', 'z')
  await unfold('many/')
  await until('sorted by name', async () => (await names()).join().includes('note 1,note 2,note 3'))
  await sortBy('Name, Z to A')
  await until('sorted backwards', async () => (await names()).join().includes('note 300,note 299'))
  await until('sort saved', async () => (await call(page, 'getSettings')).fileSort === 'name-desc')
  await sortBy('Name, A to Z')
  await until('sorted again', async () => (await names()).join().includes('note 1,note 2'))
  await page.click('[aria-label="Sort files"]')
  await shot(page, 'sort')
  await page.keyboard.press('Escape')
  assert((await page.locator('.tree .row').count()) < 80, 'only the rows in view are drawn')

  // The wheel scrolls during a drag, and so does holding the pointer near an edge.
  const top = () => page.locator('.tree').evaluate((el) => el.scrollTop)
  const middle = async (key) => {
    const b = await row(key).boundingBox()
    return [b.x + b.width / 2, b.y + b.height / 2]
  }
  const box = await page.locator('.tree').boundingBox()
  const centre = [box.x + box.width / 2, box.y + box.height / 2]
  await page.mouse.move(...(await middle('many/note 1.md')))
  await page.mouse.down()
  await page.mouse.move(...centre, { steps: 4 })
  await page.mouse.wheel(0, 900)
  await until('wheel scrolls while dragging', async () => (await top()) >= 600)
  await page.mouse.move(centre[0], box.y + box.height - 6)
  const wheeled = await top()
  await until('edge scrolls while dragging', async () => (await top()) > wheeled + 1500)
  await shot(page, 'dragging')
  await until('scrolled to the end', () =>
    page.locator('.tree').evaluate((el) => el.scrollTop + el.clientHeight >= el.scrollHeight - 1),
  )
  // Zebra is at the top of the vault, so dropping on it puts the note there.
  await page.mouse.move(...(await middle('Zebra.md')))
  await page.mouse.move(...(await middle('Zebra.md')))
  await page.mouse.up()
  await has('dropped after scrolling', 'note 1.md')

  // Escape calls a drag off.
  await page.mouse.move(...(await middle('Zebra.md')))
  await page.mouse.down()
  await page.mouse.move(...centre, { steps: 4 })
  await page.waitForSelector('.drag-ghost')
  await page.keyboard.press('Escape')
  await page.waitForSelector('.drag-ghost', { state: 'detached' })
  await page.mouse.up()
  assert((await paths()).includes('Zebra.md'))

  // The keyboard.
  await page.locator('.tree').focus()
  await page.keyboard.press('Home')
  assert.equal(await top(), 0)
  const at = () => page.locator('.tree .row.cursor').getAttribute('data-key')
  await page.keyboard.type('many')
  assert.equal(await at(), 'many/')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Shift+ArrowDown')
  await page.keyboard.press('Shift+ArrowDown')
  assert.equal(await page.locator('.tree .picked').count(), 3)
  await page.keyboard.press('Escape')
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('ArrowLeft')
  assert.equal(await row('many/').getAttribute('aria-expanded'), 'false')
  await page.keyboard.press('End')
  assert.equal(await at(), 'Zebra.md')
  await page.keyboard.press('Enter')
  await until('opened from the keyboard', async () => (await editorText(page)) === 'z')
  await page.locator('.tree').focus()
  await page.keyboard.press('F2')
  await until('rename asked', async () => (await page.inputValue('.small input')).includes('Zebra'))
  await page.keyboard.press('Escape')
  assert.deepEqual(d.errors, [])
  await d.close()
}

async function remembering() {
  const d = await launch('remembering')
  const { page } = d
  await create(d)
  const note = (day, text) => call(page, 'createNote', `daily_notes/${day}.md`, text)
  await note('2021-05-04', '# Morning\n\nPlanted **beans** with [[Ana|her]].')
  await note('2023-05-04', '- [x] rode to the coast')
  await note('2023-05-05', 'the day after')
  await note('2025-05-04', 'still to come')
  await note('2022-05-04', '  \n')
  await note('2024-05-04', 'This year.')
  await page.waitForSelector('.tree >> text="daily_notes"')
  await openNote(page, '2024-05-04')
  const list = page.locator('.on-this-day')
  await list.waitFor()
  assert.match(
    await list.innerText(),
    /^On this day\s+2023 Thursday\s+rode to the coast\s+2021 Tuesday\s+Planted beans with her\.$/,
  )
  await shot(page, 'on-this-day')

  // Its heading folds it up, for every day and the next time too.
  const heading = list.locator('h2 button')
  await heading.click()
  await until('folded', async () => (await list.innerText()).trim() === 'On this day')
  assert.equal(await heading.getAttribute('aria-expanded'), 'false')
  // The arrow turns to point at the heading's side.
  await until('arrow turned', () =>
    heading.locator('.icon').evaluate((el) => getComputedStyle(el).transform === 'none'),
  )
  await shot(page, 'on-this-day-folded')
  await openNote(page, '2023-05-04')
  await until('folded there too', async () => (await list.innerText()).trim() === 'On this day')
  await openNote(page, '2024-05-04')
  await until('remembered', async () => (await call(page, 'getWorkspace')).onThisDayFolded)
  await heading.click()
  await until('unfolded', async () => (await list.innerText()).includes('rode to the coast'))

  // It follows changes to those notes.
  const old = await call(page, 'readText', 'daily_notes/2023-05-04.md')
  await call(page, 'saveText', 'daily_notes/2023-05-04.md', 'rode home', old.blob)
  await until('updated', async () => (await list.innerText()).includes('rode home'))

  await list.locator('button', { hasText: '2021' }).click()
  await until('opened', async () => (await page.locator('.where').innerText()).includes('2021-05-04'))
  assert.equal(await list.count(), 0, 'nothing is earlier than the first year')
  await page.keyboard.press('Alt+ArrowLeft')
  await list.waitFor()
  await page.keyboard.press('Control+,')
  await page.click('.settings nav >> text="Daily notes"')
  await shot(page, 'settings-daily')
  await page.click('text=Show “On this day”')
  await until('turned off', async () => (await list.count()) === 0)
  assert.deepEqual(d.errors, [])
  await d.close()
}

async function playing() {
  const d = await launch('playing')
  const { page } = d
  await create(d)
  const add = (name, data) =>
    page.evaluate(
      ([n, b]) => window.bridge.call('attach', [n, Uint8Array.from(atob(b), (c) => c.charCodeAt(0))]),
      [name, data.toString('base64')],
    )
  await add('talk.wav', wav(30))
  await add('film.webm', await readFile(path.join(import.meta.dirname, 'film.webm')))
  await add('paper.pdf', pdf(...Array.from({ length: 12 }, (_, i) => `XYZZYPAGE ${i + 1}`)))
  await add('broken.mp3', Buffer.from('nothing'))
  await add('broken.pdf', Buffer.from('nothing'))
  await call(
    page,
    'createNote',
    'Media.md',
    '![[talk.wav]]\n\n![[film.webm|200]]\n\n![clip](attachments/film.webm)\n\n![[broken.mp3]]\n\n[[paper.pdf]]\n\nend',
  )
  await page.waitForSelector('.tree >> text="Media"')
  await openNote(page, 'Media')
  await page.locator('.cm-line', { hasText: 'end' }).click()
  const state = (sel) =>
    page
      .locator(sel)
      .first()
      .evaluate((e) => ({ long: Math.round(e.duration), wide: e.offsetWidth, picture: e.videoWidth }))
  await until('sound', async () => (await state('.cm-player audio')).long === 30)
  await until('video', async () => (await state('.cm-player video')).picture === 64)
  assert.equal((await state('.cm-player video')).wide, 200)
  await until('the same file twice', async () => (await page.locator('.cm-player video').count()) === 2)
  await until('unplayable', async () => (await page.innerText('.cm-player.missing')).includes('can’t be played'))

  // It plays on while writing, with the cursor on its own line, and with another tab in front.
  await page
    .locator('.cm-player audio')
    .first()
    .evaluate((e) => {
      e.muted = true
      window.sound = e
      return e.play()
    })
  const at = () => page.evaluate(() => window.sound.isConnected && !window.sound.paused && window.sound.currentTime)
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' of it')
  await page.keyboard.press('Control+Home')
  await page.waitForSelector('.cm-source')
  await page.keyboard.press('Control+End')
  await until('still playing', at)
  await shot(page, 'media-note')
  await page.locator('.cm-wikilink', { hasText: 'paper' }).click({ modifiers: ['Control'] })
  await until('opened', async () => (await page.locator('.where').innerText()).includes('paper.pdf'))
  const before = await at()
  await until('playing behind', async () => (await at()) > before)

  // Pages are drawn as they come into view, and their words can be selected.
  const shown = page.locator('.page:not([hidden])')
  const sheet = shown.locator('.pdf-page')
  await until('page 1', async () => (await sheet.first().innerText()).includes('XYZZYPAGE 1'))
  assert.equal(await sheet.count(), 12)
  assert((await shown.locator('canvas').count()) < 12, 'far pages wait')
  const ink = await sheet
    .first()
    .locator('canvas')
    .evaluate((c) => {
      const { data } = c.getContext('2d').getImageData(0, 0, c.width, Math.floor(c.height / 4))
      return data.some((v, i) => i % 4 === 0 && v < 100)
    })
  assert(ink, 'text is drawn')
  await shot(page, 'pdf')
  const wide = () => sheet.first().evaluate((e) => e.offsetWidth)
  const fit = await wide()
  await page.click('[aria-label="Zoom out"]')
  await until('smaller', async () => Math.abs((await wide()) - fit * 0.75) < 2)
  await sheet.last().scrollIntoViewIfNeeded()
  await until('last page', async () => (await sheet.last().innerText()).includes('XYZZYPAGE 12'))
  await until('first page let go', async () => (await sheet.first().locator('canvas').count()) === 0)

  const go = async (name) => {
    await page.keyboard.press('Control+o')
    await page.keyboard.type(name)
    await page.keyboard.press('Enter')
    await until(name, async () => (await page.locator('.where').innerText()).includes(name))
  }
  await go('broken.pdf')
  await until('damaged', async () => (await shown.innerText()).includes('can’t be shown'))
  await go('talk.wav')
  await until('on its own', async () => (await state('.page:not([hidden]) .player audio')).long === 30)
  assert.deepEqual(d.errors, [])

  // Nothing readable was written on the way.
  await lock(page)
  await until('lock screen', () => inWindow(d, `!!document.querySelector('form.unlock')`))
  for (const [p, data] of [...(await everyFile(d.home)), ...(await everyFile(d.config))])
    assert(!/XYZZY(SOUND|PAGE)/.test(data.toString('latin1')), `readable media on disk: ${p}`)
  await d.close()
}

async function backingUp() {
  const d = await launch('backing-up')
  const { page } = d
  await create(d)
  await call(page, 'createNote', 'Plan.md', 'XYZZYBACKUP one')
  const folder = path.join(base, 'backups')
  await mkdir(folder)
  const answer = (p) =>
    d.app.evaluate(({ dialog }, p) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] })
    }, p)
  await page.keyboard.press('Control+,')
  await page.click('.settings nav >> text="Vault"')
  const pane = page.locator('.settings .pane')

  await answer(d.vault)
  await page.click('.settings >> text="Choose a folder…"')
  await until('refused', async () => (await pane.innerText()).includes('inside the vault’s own folder'))
  await answer(folder)
  await page.click('.settings >> text="Choose a folder…"')
  await until('first backup', async () => (await pane.innerText()).includes('Backed up just now'))
  await page.locator('.settings h3 >> text="Backups"').scrollIntoViewIfNeeded()
  await shot(page, 'backups')
  const [first] = await readdir(folder)
  assert.match(first, /^vault backup \d{4}-\d\d-\d\d \d\d\.\d\d$/)

  // Nothing new, so nothing to do. The window's state may still be saved once, which counts as new.
  await until('nothing to do', async () => {
    await call(page, 'backUpNow')
    const before = await readdir(folder)
    await call(page, 'backUpNow')
    return before.join() === (await readdir(folder)).join()
  })
  // Then a change, which takes today's place.
  const [unchanged] = await readdir(folder)
  await call(page, 'createNote', 'Later.md', 'XYZZYBACKUP two')
  await call(page, 'backUpNow')
  const [second, ...more] = await readdir(folder)
  assert.deepEqual(more, [])
  assert.notEqual(second, unchanged)
  for (const [p, data] of await everyFile(folder))
    assert(!/XYZZY|Plan|Later/.test(p + data.toString('latin1')), `readable backup: ${p}`)

  await page.click('.settings >> text="Browse backups"')
  await page.fill('.recovery input[type=password]', PASSWORD)
  await page.click('.recovery button.primary')
  await page.click('.recovery li >> text="Plan.md"')
  await until('backup preview', async () => (await page.innerText('.recovery pre')) === 'XYZZYBACKUP one')
  await page.click('.recovery button.primary')
  await page.waitForSelector('.where >> text="Plan 2.md"')
  assert.equal(await text(page, 'Plan 2.md'), 'XYZZYBACKUP one')
  await page.keyboard.press('Control+,')
  await page.click('.settings nav >> text="Vault"')
  // The drive goes away, and comes back.
  await rename(folder, `${folder}-away`)
  await page.click('.settings >> text="Back up now"')
  await until('problem', async () => (await pane.innerText()).includes('The folder isn’t there'))
  await shot(page, 'backups-failed')
  await assert.rejects(readdir(folder), 'no folder is made in its place')
  await call(page, 'createNote', 'Meanwhile.md', 'XYZZYBACKUP three')
  await rename(`${folder}-away`, folder)
  await page.click('.settings >> text="Back up now"')
  await until('fine again', async () => {
    const s = await call(page, 'backupStatus')
    return !s.running && !s.error
  })
  assert(!(await pane.innerText()).includes('The folder isn’t there'))
  assert.deepEqual(d.errors, [])
  await d.close()

  // Another computer, with only the backup.
  const [latest, ...others] = await readdir(folder)
  assert.deepEqual(others, [])
  assert.notEqual(latest, second)
  const restored = await launch('guided-restore')
  const choose = async (dir) =>
    restored.app.evaluate(({ dialog }, p) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] })
    }, dir)
  await choose(path.join(folder, latest))
  await restored.page.click('text="Restore a backup"')
  await choose(restored.home)
  await restored.page.click('text="Choose destination…"')
  await restored.page.fill('input[type=password]', PASSWORD)
  await restored.page.click('button.primary')
  await restored.page.waitForSelector('.shell')
  assert.equal(await text(restored.page, 'Plan.md'), 'XYZZYBACKUP one')
  assert((await readdir(path.join(folder, latest))).includes('backup.json'))
  await restored.close()
  const other = await launch('restoring')
  await call(other.page, 'unlock', path.join(folder, latest), PASSWORD)
  assert.equal(await text(other.page, 'Plan.md'), 'XYZZYBACKUP one')
  assert.equal(await text(other.page, 'Later.md'), 'XYZZYBACKUP two')
  assert.equal(await text(other.page, 'Meanwhile.md'), 'XYZZYBACKUP three')
  assert(!(await readdir(path.join(folder, latest))).includes('backup.json'), 'it’s a vault of its own now')
  await other.close()

  // Being told, once it hasn't worked for a while.
  const file = path.join(d.config, 'vaults.json')
  const known = JSON.parse(await readFile(file, 'utf8'))
  Object.assign(known.vaults[0].backup, { folder: `${folder}-gone`, last: Date.now() - 9 * 86400e3 })
  await writeFile(file, JSON.stringify(known))
  const again = await launch('backing-up')
  await unlock(again)
  await again.page.waitForSelector('.sync.late', { timeout: 20_000 })
  await shot(again.page, 'backups-late')
  await again.close()
}

async function updating() {
  const d = await launch('updating')
  const { page } = d
  // GitHub is stubbed, and every address asked for is kept.
  await d.app.evaluate(({ shell }) => {
    const at = 'https://github.com/TaylorMichaelHall/graphite/releases'
    globalThis.asked = []
    globalThis.opened = []
    globalThis.fetch = async (url) => {
      globalThis.asked.push(url)
      return new Response(null, { status: 302, headers: { location: `${at}/tag/v99.1.0` } })
    }
    shell.openExternal = async (url) => void globalThis.opened.push(url)
  })
  const asked = () => d.app.evaluate(() => globalThis.asked.length)
  await create(d)
  await page.waitForSelector('.ask-updates')
  await until('window drawn', async () => (await page.screenshot()).length > 0)
  await shot(page, 'updates-ask')
  assert.equal(await asked(), 0, 'nothing is asked before you agree')
  await page.click('.ask-updates >> text="No"')
  await page.waitForSelector('.ask-updates', { state: 'detached' })
  await until('saved', async () => (await call(page, 'getSettings')).updates === false)
  assert.equal(await asked(), 0)

  // Asking by hand works while it's off, and puts nothing in the sidebar.
  await page.keyboard.press('Control+,')
  await page.click('.settings nav >> text="Vault"')
  await page.click('.settings >> text="Check now"')
  await until('told', async () => (await page.innerText('.settings')).includes('Graphite 99.1.0 is out. You have'))
  assert.equal(await asked(), 1)
  assert.equal(await page.locator('.sync.update').count(), 0)
  await page.locator('.settings .check', { hasText: 'Tell me about new versions' }).locator('input').check()
  await page.locator('.settings h3 >> text="Updates"').scrollIntoViewIfNeeded()
  await shot(page, 'updates-settings')
  // Closing is always in reach, however far down you are.
  assert((await page.locator('.settings .pane').evaluate((e) => e.scrollTop)) > 100)
  const top = (s) => page.locator(s).evaluate((e) => Math.round(e.getBoundingClientRect().top))
  assert.equal(await top('.settings .pane > header'), await top('.settings .pane'), 'nothing shows above the title')
  await page.click('.settings [aria-label="Close"]')
  await page.waitForSelector('.settings', { state: 'detached' })
  await page.click('.sync.update >> text="Graphite 99.1.0 is out"')
  await shot(page, 'updates-sidebar')
  assert.deepEqual(await d.app.evaluate(() => globalThis.opened), [
    'https://github.com/TaylorMichaelHall/graphite/releases/tag/v99.1.0',
  ])
  assert.deepEqual(d.errors, [])
  await d.close()
}

async function coding() {
  const d = await launch('coding')
  const { page } = d
  await create(d)
  await call(page, 'createNote', 'Code.md', '')
  await call(page, 'createNote', 'Shows it.md', '![[Code]]\n\nend')
  await until('listed', () => page.locator('.tree .row', { hasText: 'Shows it' }).count())
  await openNote(page, 'Code')
  await page.click('.cm-content')

  // Three backticks make a whole block, ready to type in.
  await page.keyboard.type('```')
  assert.equal(await editorText(page), '```\n```')
  await shot(page, 'code-typed')
  await page.keyboard.type('js\nconst a = 1\n\nconst b = 2')
  await page.keyboard.press('Control+End')
  await page.keyboard.type('\n\nBetween\n\n> ```\nquoted')
  await page.keyboard.press('Control+End')
  await page.keyboard.type('\n\nThe end')
  const whole = '```js\nconst a = 1\n\nconst b = 2\n```\n\nBetween\n\n> ```\n> quoted\n> ```\n\nThe end'
  assert.equal(await editorText(page), whole)

  // The button shows for the block the mouse is over, wherever in it that is.
  const buttons = page.locator('.cm-copy button')
  const seen = () => buttons.evaluateAll((all) => all.map((b) => getComputedStyle(b).opacity).join())
  const copied = () => d.app.evaluate(({ clipboard }) => clipboard.readText())
  await page.locator('.cm-line', { hasText: 'Between' }).hover()
  assert.equal(await seen(), '0,0')
  await page.locator('.cm-line', { hasText: 'const b' }).hover()
  await until('first', async () => (await seen()) === '1,0')
  await shot(page, 'code-hover')
  await buttons.first().click()
  await until('copied', async () => (await copied()) === 'const a = 1\n\nconst b = 2')
  assert.equal(await buttons.first().getAttribute('title'), 'Copied')
  await shot(page, 'code-copied')
  await page.locator('.cm-line', { hasText: 'quoted' }).hover()
  await until('second', async () => (await seen()) === '0,1')
  await buttons.last().click()
  await until('copied from a quote', async () => (await copied()) === 'quoted')
  await page.locator('.today-button').hover()
  await until('none', async () => (await seen()) === '0,0')
  assert.equal(await editorText(page), whole, 'copying changes nothing')
  await until('saved', async () => (await text(page, 'Code.md')) === whole)

  // Dragging over things with a background of their own selects them, and it can be seen.
  await call(
    page,
    'createNote',
    'Boxes.md',
    '---\nkind: test\n---\n\n```\nfirst line\nsecond line\n```\n\n`inline code` and ==marked text==\n\nplain',
  )
  await until('listed', () => page.locator('.tree .row', { hasText: 'Boxes' }).count())
  await openNote(page, 'Boxes')
  const selected = () =>
    page.evaluate(() => {
      const c = document.querySelector('.cm-content')
      const { state } = (c.cmTile ?? c.cmView).view
      return state.sliceDoc(state.selection.main.from, state.selection.main.to)
    })
  const drag = async (el, what) => {
    // Clicking first shows any markdown, so nothing moves while dragging.
    await el.click()
    await page.mouse.move(0, 0)
    const box = await el.boundingBox()
    const y = box.y + box.height / 2
    // A sliver at the top of the letters, clear of the cursor.
    const clip = { x: box.x + 30, y: box.y + 3, width: 20, height: box.height - 6 }
    const before = await page.screenshot({ clip })
    await page.mouse.move(box.x + 16, y)
    await page.mouse.down()
    await page.mouse.move(box.x + 50, y, { steps: 4 })
    await page.mouse.move(box.x + 72, y, { steps: 4 })
    await page.mouse.up()
    await page.mouse.move(0, 0)
    assert((await selected()).length > 2, `${what} is selected`)
    await shot(page, `select-${what.replace(' ', '-')}`)
    assert(!before.equals(await page.screenshot({ clip })), `the selection shows in ${what}`)
  }
  const unseen = []
  for (const [what, el] of [
    ['plain text', page.locator('.cm-line', { hasText: 'plain' })],
    ['a code block', page.locator('.cm-line', { hasText: 'second line' })],
    ['inline code', page.locator('.cm-code')],
    ['a highlight', page.locator('.cm-highlight')],
    ['properties', page.locator('.cm-props', { hasText: 'kind' })],
  ])
    await drag(el, what).catch((e) => unseen.push(e.message.split('\n')[0]))
  assert.deepEqual(unseen, [])

  // The same in a note shown inside another.
  await openNote(page, 'Shows it')
  await page.locator('.cm-embed .cm-line', { hasText: 'const a' }).hover()
  await until('embedded', async () => (await seen()) === '1,0')
  await buttons.first().click()
  await until('copied from an embed', async () => (await copied()) === 'const a = 1\n\nconst b = 2')
  assert.deepEqual(d.errors, [])
  await d.close()
}

async function journalTools() {
  const d = await launch('journal-tools')
  const { page } = d
  try {
    await create(d)
    await call(page, 'createNote', 'daily_notes/2024-03-01.md', 'Early spring')
    await call(page, 'createNote', 'daily_notes/2025/2025-08-01.md', 'Late summer')
    const p = 'Summer.md'
    await call(page, 'createNote', p, 'First draft')
    await call(page, 'saveText', p, 'Second draft', (await call(page, 'readText', p)).blob)
    await page.waitForSelector('.tree >> text="Summer"')
    await openNote(page, 'Summer')
    const run = async (q) => {
      await page.keyboard.press('Control+p')
      await page.getByPlaceholder('Find a command').fill(q)
      await page.keyboard.press('Enter')
    }
    await run('Pin note')
    await run('Add to favorites')
    await page.waitForSelector('.shortcuts >> text="Favorites"')
    assert.equal(await page.locator('.shortcuts button').count(), 2)
    await run('Earlier versions')
    await page.locator('.history li button').nth(1).click()
    await page.waitForSelector('.history .removed')
    assert.match(await page.innerText('.history .removed'), /First draft/)
    assert.match(await page.innerText('.history .added'), /Second draft/)
    await page.selectOption('.compare select', '-1')
    await until('preview', async () => (await page.innerText('.history pre')) === 'First draft')
    await page.keyboard.press('Escape')
    await run('Journal timeline')
    await page.waitForSelector('.feed >> text="Early spring"')
    assert.match(await page.locator('.feed article').first().innerText(), /Late summer/)
    await page.selectOption('.timeline select', '2024-03')
    assert.equal(await page.locator('.feed article').count(), 1)
    await page.click('.feed article button')
    await page.waitForSelector('.where >> text=/2024-03-01/')
    await page.locator('.shortcuts button').first().click()
    await until('opened favorite', async () => (await editorText(page)) === 'Second draft')
    await page.keyboard.press('Control+a')
    await run('Bold')
    await until('formatting from palette', async () => (await editorText(page)) === '**Second draft**')
    await run('Rename or move')
    await page.fill('dialog input', 'Daylight.md')
    await page.keyboard.press('Enter')
    await page.waitForSelector('.shortcuts button[title="Daylight.md"]')
    await until('workspace', async () => (await call(page, 'getWorkspace')).pinned.includes('Daylight.md'))
    assert.deepEqual((await call(page, 'getWorkspace')).favorites, ['Daylight.md'])
    assert.deepEqual(d.errors, [])
  } finally {
    await d.close()
  }
}

async function writingTools() {
  const d = await launch('writing-tools')
  const { page } = d
  const press = (key) => page.keyboard.press(key)
  const run = async (q) => {
    await press('Control+p')
    await page.getByPlaceholder('Find a command').fill(q)
    await press('Enter')
  }
  try {
    await create(d)
    const today = await page.innerText('.where')
    await page.keyboard.type('Morning')
    await press('Control+Shift+j')
    await page.fill('.writing textarea', 'Remember lunch')
    await press('Control+Enter')
    await until('captured in the open editor', async () =>
      /^Morning\n\n\d\d:\d\d — Remember lunch$/.test(await editorText(page)),
    )
    await run('New note from template')
    await page.fill('.writing input', 'Meeting')
    await press('Enter')
    await page.waitForSelector('.where >> text="Templates/Meeting.md"')
    await page.click('.cm-content')
    await page.keyboard.insertText('# {{title}} {{date}} {{time}}\n- [ ] Follow up')
    await run('New note from template')
    await page.fill('.writing input', 'Work/Planning')
    await press('Enter')
    await until('new note from template', async () =>
      /^# Planning \d{4}-\d\d-\d\d \d\d:\d\d\n- \[ \] Follow up$/.test(await editorText(page)),
    )
    await page.click('.journal-nav >> text="Capture"')
    await page.fill('.writing textarea', 'Another thought')
    await page.click('.writing .primary')
    await until('appended in background', async () => (await text(page, today)).endsWith('Another thought'))
    assert.equal(await page.innerText('.where'), 'Work/Planning.md')
    await page.click('.journal-nav >> text="Tasks"')
    await page.waitForSelector('.tasks input')
    assert.equal(await page.locator('.tasks input').count(), 1)
    await page.click('.tasks input')
    await page.waitForSelector('.tasks >> text=/No open tasks/')
    await press('Escape')
    await until('completion reflected in editor', async () => (await editorText(page)).includes('[x] Follow up'))
    await press('Control+Shift+f')
    await page.getByPlaceholder('Search every note').fill('Follow')
    await page.selectOption('.filters select[aria-label=Folder]', 'Work')
    await page.selectOption('.filters select[aria-label=Dates]', 'week')
    await page.click('.filters button')
    await press('Escape')
    await page.click('.shortcuts button')
    assert.equal(await page.inputValue('.filters select[aria-label=Folder]'), 'Work')
    assert.equal(await page.inputValue('.filters select[aria-label=Dates]'), 'week')
    await page.waitForSelector('.snippet >> text=/Follow/')
    await until(
      'saved search persisted',
      async () => (await call(page, 'getWorkspace')).savedSearches[0]?.q === 'Follow',
    )
    await page.click('.filters button')
    await press('Escape')
    assert.equal(await page.locator('.shortcuts button').count(), 0)
    await press('F11')
    await page.waitForSelector('.focused')
    assert.equal(await page.isVisible('.bar'), false)
    assert.equal(await page.isVisible('aside'), false)
    await run('Enable typewriter scrolling')
    await page.waitForSelector('.typewriter')
    await press('Control+End')
    await page.keyboard.insertText('\n' + 'Another line\n'.repeat(50))
    await until('cursor centered', () =>
      page.evaluate(() => {
        const cursor = document.querySelector('.cm-cursor')
        return cursor && Math.abs(cursor.getBoundingClientRect().top - window.innerHeight / 2) < 50
      }),
    )
    await press('Escape')
    await page.waitForSelector('aside')
    assert.equal(await page.isVisible('.bar'), true)
    assert.deepEqual(d.errors, [])
  } finally {
    await d.close()
  }
}

async function statistics() {
  const d = await launch('statistics')
  const { page } = d
  try {
    await create(d)
    const show = () => page.getByRole('button', { name: 'Statistics', exact: true }).click()
    await show()
    await page.waitForSelector('.statistics >> text=/Write in a daily note/')
    await page.keyboard.press('Escape')
    for (const [p, content] of Object.entries({
      'Garden.md': '[[Spring plans]] [[Seed catalog]]',
      'Spring plans.md': 'Plant tomatoes',
      'Seed catalog.md': 'Seeds',
      'Orchard.md': '[[Spring plans]] [[Seed catalog]]',
      'Loose ends.md': 'Alone',
      'daily_notes/2023-12-30.md': '[[Orchard]]',
      'daily_notes/2024-02-28.md': '[[Garden]] [[Garden]]',
      'daily_notes/2024-02-29.md': '[[Garden]] [[Orchard]]',
      'daily_notes/2024-04-02.md': '[[Garden]]',
    }))
      await call(page, 'createNote', p, content)
    await show()
    await page.selectOption('.statistics select', '2024')
    await page.waitForSelector('.stat-matrix button[title="Garden.md"]')
    assert.deepEqual(await page.locator('.totals dd').allTextContents(), ['3', '5', '2', '2'])
    assert.equal(await page.innerText('.stat-matrix div:has(> button[title="Garden.md"]) > strong'), '3')
    await page.locator('.stat-matrix button[aria-expanded]').first().click()
    assert.equal(await page.locator('.stat-entries button').count(), 2)
    await shot(page, 'statistics-journal')
    await page.click('.stat-matrix button[title="Garden.md"]')
    await page.waitForSelector('.stat-detail >> text=/Both link to/')
    await shot(page, 'statistics-links')
    await page.click('.stat-detail > button[title="Orchard.md"]')
    assert.equal(await page.innerText('.stat-detail header strong'), 'Orchard.md')
    await page.click('[aria-label="Previous connection"]')
    assert.equal(await page.innerText('.stat-detail header strong'), 'Garden.md')
    await page.selectOption('.stat-list select', 'alone')
    assert.equal(await page.locator('.stat-list button').count(), 1)
    await page.click('.stat-list button')
    await page.click('.statistics >> text="Open note"')
    await page.waitForSelector('.where >> text="Loose ends.md"')
    await show()
    await page.selectOption('.statistics select', '2024')
    await page.locator('.stat-grid button').nth(1).click()
    await page.waitForSelector('.where >> text=/2024-02-29/')
    assert.deepEqual(d.errors, [])
  } finally {
    await d.close()
  }
}

const all = {
  statistics,
  writingTools,
  journalTools,
  coding,
  updating,
  backingUp,
  playing,
  remembering,
  tabbing,
  embedding,
  editing,
  marking,
  folding,
  organizing,
  secrecy,
  exporting,
  ...(process.env.S3_ENDPOINT ? { syncing } : {}),
}
if (!process.env.S3_ENDPOINT) console.log('Skipping sync: S3_ENDPOINT isn’t set.')
const only = process.env.ONLY?.split(',')
const results = await Promise.all(
  Object.entries(all)
    .filter(([name]) => !only || only.includes(name))
    .map(async ([name, fn]) => {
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
