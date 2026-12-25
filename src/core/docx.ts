import type { IRunOptions, ParagraphChild } from 'docx'
import {
  AlignmentType,
  BorderStyle,
  Document,
  ExternalHyperlink,
  FootnoteReferenceRun,
  HeadingLevel,
  ImageRun,
  LevelFormat,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx'
import { CODE_COLORS } from '../shared/code.ts'
import { body, embedKey } from '../shared/parts.ts'
import type { Bundle } from './export.ts'
import { colors, embedded } from './export.ts'
import type { Embedded } from './markdown.ts'
import { md } from './markdown.ts'

type Token = ReturnType<typeof md.parse>[number]
/** Pixel size of a picture, or null if it isn't a kind Word can show. */
export type Measure = (data: Uint8Array) => { width: number; height: number; type: 'png' | 'jpg' } | null

const HEADINGS = [
  HeadingLevel.HEADING_1,
  HeadingLevel.HEADING_2,
  HeadingLevel.HEADING_3,
  HeadingLevel.HEADING_4,
  HeadingLevel.HEADING_5,
  HeadingLevel.HEADING_6,
]
const MAX_WIDTH = 600

export async function asDocx(b: Bundle, measure: Measure): Promise<Uint8Array> {
  const code = await colors(b)
  const images = new Map<string, ImageRun>()
  const children: (Paragraph | Table)[] = []
  const footnotes: Record<string, { children: Paragraph[] }> = {}
  /** Word numbers footnotes through the whole document, markdown from 1 in each note. */
  let before = 0
  let used = 0
  let lists = 0

  const picture = async (target: string): Promise<ParagraphChild> => {
    const p = b.links.resolve(target)
    const data = p && (b.others.includes(p) || b.inner.includes(p)) ? await b.read(p) : null
    const size = data && measure(data)
    if (!data || !size) return new TextRun({ text: `[Picture: ${target}]`, italics: true })
    const scale = Math.min(1, MAX_WIDTH / size.width)
    const run = new ImageRun({
      type: size.type,
      data,
      transformation: { width: Math.round(size.width * scale), height: Math.round(size.height * scale) },
    })
    images.set(target, run)
    return run
  }

  const codeRuns = (text: string, info: string): TextRun[] =>
    (code(text, info) ?? [{ text, kind: null }]).flatMap(({ text, kind }) =>
      text.split('\n').map(
        (part, k) =>
          new TextRun({
            text: part,
            font: 'Consolas',
            size: 20,
            break: k ? 1 : 0,
            ...(kind && { color: CODE_COLORS.light[kind].slice(1), italics: kind === 'comment' }),
          }),
      ),
    )

  const inline = async (tokens: Token[], base: IRunOptions = {}): Promise<ParagraphChild[]> => {
    const out: ParagraphChild[] = []
    let style: Record<string, unknown> = { ...base }
    let link: { href: string; runs: ParagraphChild[] } | null = null
    const add = (r: ParagraphChild) => (link ? link.runs : out).push(r)
    const text = (t: string, extra: object = {}) =>
      add(new TextRun({ ...style, ...(link ? { style: 'Hyperlink' } : {}), ...extra, text: t } as IRunOptions))
    for (const t of tokens) {
      switch (t.type) {
        case 'text':
          if (t.content) text(t.content)
          break
        case 'softbreak':
        case 'hardbreak':
          add(new TextRun({ break: 1 }))
          break
        case 'code_inline':
          text(t.content, { font: 'Consolas' })
          break
        case 'strong_open':
          style = { ...style, bold: true }
          break
        case 'strong_close':
          style = { ...style, bold: base.bold }
          break
        case 'em_open':
          style = { ...style, italics: true }
          break
        case 'em_close':
          style = { ...style, italics: base.italics }
          break
        case 's_open':
          style = { ...style, strike: true }
          break
        case 's_close':
          style = { ...style, strike: undefined }
          break
        case 'mark_open':
          style = { ...style, highlight: 'yellow' }
          break
        case 'mark_close':
          style = { ...style, highlight: undefined }
          break
        case 'checkbox':
          text(t.meta?.checked ? '☑ ' : '☐ ')
          break
        case 'footnote_ref':
          if (t.meta?.subId) text(String(before + Number(t.meta?.id) + 1), { superScript: true })
          else add(new FootnoteReferenceRun(before + Number(t.meta?.id) + 1))
          break
        case 'image':
          add(await picture(String(t.meta?.target ?? t.attrGet('src') ?? '')))
          break
        case 'link_open':
          link = { href: String(t.attrGet('href') ?? ''), runs: [] }
          break
        case 'link_close':
          if (link) out.push(new ExternalHyperlink({ link: link.href, children: link.runs }))
          link = null
          break
      }
    }
    return out
  }

  /** Adds a note's text, and that of the notes it shows, `quote` levels in. */
  const write = async (note: string, path: string, trail: string[], quote: number) => {
    const all = md.parse(body(note), {
      href: () => null,
      image: (t: string) => t,
      embed: (t: string, h: string, alias: string) => {
        const e = embedded(b, path, trail, t, h, alias)
        return e && { ...e, key: embedKey(e.path, h) }
      },
    })
    const mine = used
    before = mine
    used += all.filter((t) => t.type === 'footnote_open').length
    const end = all.findIndex((t) => t.type === 'footnote_block_open')
    const tokens = end < 0 ? all : all.slice(0, end)
    const stack: { ordered: boolean; instance: number }[] = []
    let itemStart = false
    let heading = 0
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i]!
      if (t.type === 'bullet_list_open' || t.type === 'ordered_list_open')
        stack.push({ ordered: t.type[0] === 'o', instance: ++lists })
      else if (t.type === 'bullet_list_close' || t.type === 'ordered_list_close') stack.pop()
      else if (t.type === 'list_item_open') itemStart = true
      else if (t.type === 'blockquote_open') quote++
      else if (t.type === 'blockquote_close') quote--
      else if (t.type === 'embed') {
        const e = t.meta as unknown as Embedded & { key: string }
        const line = { left: { style: BorderStyle.SINGLE, size: 18, color: '8FB5A7', space: 10 } }
        const indent = { left: 360 * (stack.length + quote + 1) }
        children.push(
          new Paragraph({ children: [new TextRun({ text: e.title, bold: true, size: 18 })], border: line, indent }),
        )
        await write(e.text, e.path, [...trail, e.key], stack.length + quote + 1)
        before = mine
        itemStart = false
      } else if (t.type === 'heading_open') heading = Number(t.tag[1])
      else if (t.type === 'heading_close') heading = 0
      else if (t.type === 'hr')
        children.push(
          new Paragraph({ border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: 'B0B8BD', space: 1 } } }),
        )
      else if (t.type === 'fence' || t.type === 'code_block')
        children.push(
          new Paragraph({
            shading: { type: ShadingType.CLEAR, fill: 'EEF1F2' },
            children: codeRuns(t.content.replace(/\n$/, ''), t.type === 'fence' ? t.info : ''),
          }),
        )
      else if (t.type === 'table_open') {
        const rows: TableRow[] = []
        let cells: TableCell[] = []
        for (; tokens[i]!.type !== 'table_close'; i++) {
          const c = tokens[i]!
          if (c.type === 'tr_open') cells = []
          else if (c.type === 'tr_close') rows.push(new TableRow({ children: cells }))
          else if (c.type === 'th_open' || c.type === 'td_open') {
            const align = /text-align:(\w+)/.exec(String(c.attrGet('style') ?? ''))?.[1]
            cells.push(
              new TableCell({
                margins: { top: 60, bottom: 60, left: 110, right: 110 },
                children: [
                  new Paragraph({
                    alignment:
                      align === 'right' ? AlignmentType.RIGHT : align === 'center' ? AlignmentType.CENTER : undefined,
                    children: await inline(tokens[i + 1]!.children ?? [], c.type === 'th_open' ? { bold: true } : {}),
                  }),
                ],
              }),
            )
          }
        }
        children.push(new Table({ rows, width: { size: 100, type: WidthType.PERCENTAGE } }), new Paragraph({}))
      } else if (t.type === 'inline') {
        const kids = await inline(t.children ?? [], t.meta?.title ? { bold: true } : {})
        const list = stack.at(-1)
        const level = Math.min(stack.length - 1, 8)
        const task = t.children?.[0]?.type === 'checkbox'
        children.push(
          new Paragraph({
            children: kids,
            heading: heading ? HEADINGS[heading - 1] : undefined,
            spacing: { after: list ? 40 : 140 },
            ...(list && itemStart && !task
              ? { numbering: { reference: list.ordered ? 'numbers' : 'bullets', level, instance: list.instance } }
              : list || quote
                ? { indent: { left: 360 * (stack.length + quote) } }
                : {}),
            ...(quote ? { border: { left: { style: BorderStyle.SINGLE, size: 18, color: 'D0D7DB', space: 10 } } } : {}),
          }),
        )
        itemStart = false
      }
    }
    let id = 0
    for (const t of end < 0 ? [] : all.slice(end)) {
      if (t.type === 'footnote_open') {
        id = before + Number(t.meta?.id) + 1
        footnotes[id] = { children: [] }
      } else if (t.type === 'inline')
        footnotes[id]!.children.push(new Paragraph({ children: await inline(t.children ?? []) }))
    }
  }
  for (const [n, d] of b.docs.entries()) {
    children.push(new Paragraph({ text: d.title, heading: HeadingLevel.TITLE, pageBreakBefore: n > 0 }))
    await write(d.text, d.path, [embedKey(d.path, '')], 0)
  }

  const levels = (make: (i: number) => { format: (typeof LevelFormat)[keyof typeof LevelFormat]; text: string }) =>
    Array.from({ length: 9 }, (_, i) => ({
      level: i,
      ...make(i),
      alignment: AlignmentType.LEFT,
      style: { paragraph: { indent: { left: 360 * (i + 1), hanging: 360 } } },
    }))
  const doc = new Document({
    creator: 'Graphite',
    title: b.name,
    footnotes,
    numbering: {
      config: [
        { reference: 'numbers', levels: levels((i) => ({ format: LevelFormat.DECIMAL, text: `%${i + 1}.` })) },
        {
          reference: 'bullets',
          levels: levels((i) => ({ format: LevelFormat.BULLET, text: ['•', '◦', '▪'][i % 3]! })),
        },
      ],
    },
    sections: [{ children }],
  })
  return new Uint8Array(await Packer.toArrayBuffer(doc))
}
