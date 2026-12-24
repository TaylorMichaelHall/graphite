import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { tags as t } from '@lezer/highlight'
import type { DelimiterType, MarkdownConfig } from '@lezer/markdown'
import { FOOTNOTE } from '../../shared/footnotes.ts'
import { TAG_NAME } from '../../shared/tags.ts'

const highlight: DelimiterType = { resolve: 'Highlight', mark: 'HighlightMark' }

const TAG = new RegExp(`^#${TAG_NAME}`, 'u')

/** Markdown additions Obsidian users expect: [[links]], ==highlights==, #tags and footnotes[^1]. */
export const journalSyntax: MarkdownConfig = {
  defineNodes: [
    'WikiLink',
    'WikiMark',
    'Highlight',
    'HighlightMark',
    'Tag',
    'FootnoteRef',
    'InlineFootnote',
    'FootnoteMark',
    { name: 'Footnote', block: true },
  ],
  parseBlock: [
    {
      name: 'Footnote',
      before: 'LinkReference',
      parse(cx, line) {
        const m = line.indent < line.baseIndent + 4 && line.text.slice(line.pos).match(FOOTNOTE)
        if (!m) return false
        const from = cx.lineStart + line.pos
        const start = from + m[0].length
        cx.addElement(
          cx.elt('Footnote', from, cx.lineStart + line.text.length, [
            cx.elt('FootnoteMark', from, from + m[0].trimEnd().length),
            ...cx.parser.parseInline(line.text.slice(line.pos + m[0].length), start),
          ]),
        )
        cx.nextLine()
        return true
      },
      endLeaf: (_, line) => FOOTNOTE.test(line.text.slice(line.pos)),
    },
  ],
  parseInline: [
    {
      name: 'WikiLink',
      before: 'Link',
      parse(cx, next, pos) {
        const embed = next === 33 // !
        const at = embed ? pos + 1 : pos
        if ((!embed && next !== 91) || cx.char(at) !== 91 || cx.char(at + 1) !== 91) return -1
        const m = cx.slice(at, cx.end).match(/^\[\[([^[\]\n]+)\]\]/)
        if (!m) return -1
        const end = at + m[0].length
        return cx.addElement(
          cx.elt('WikiLink', pos, end, [cx.elt('WikiMark', pos, at + 2), cx.elt('WikiMark', end - 2, end)]),
        )
      },
    },
    {
      name: 'FootnoteRef',
      before: 'Link',
      parse(cx, next, pos) {
        if (next !== 91 || cx.char(pos + 1) !== 94) return -1 // [^
        const m = cx.slice(pos, cx.end).match(/^\[\^[^\]\s]+\]/)
        return m ? cx.addElement(cx.elt('FootnoteRef', pos, pos + m[0].length)) : -1
      },
    },
    {
      name: 'InlineFootnote',
      before: 'Link',
      parse(cx, next, pos) {
        if (next !== 94 || cx.char(pos + 1) !== 91) return -1 // ^[
        const m = cx.slice(pos, cx.end).match(/^\^\[((?:[^[\]]|\[(?:[^[\]]|\[[^[\]]*\])*\])+)\]/)
        if (!m) return -1
        const end = pos + m[0].length
        return cx.addElement(
          cx.elt('InlineFootnote', pos, end, [
            cx.elt('FootnoteMark', pos, pos + 2),
            ...cx.parser.parseInline(m[1]!, pos + 2),
            cx.elt('FootnoteMark', end - 1, end),
          ]),
        )
      },
    },
    {
      name: 'Highlight',
      after: 'Emphasis',
      parse(cx, next, pos) {
        if (next !== 61 || cx.char(pos + 1) !== 61 || cx.char(pos + 2) === 61) return -1
        const before = cx.slice(pos - 1, pos)
        const after = cx.slice(pos + 2, pos + 3)
        return cx.addDelimiter(highlight, pos, pos + 2, !/^\s?$/.test(after), !/^\s?$/.test(before))
      },
    },
    {
      name: 'Tag',
      parse(cx, next, pos) {
        if (next !== 35 || (pos > cx.offset && !/[\s(]/.test(cx.slice(pos - 1, pos)))) return -1
        const m = cx.slice(pos, cx.end).match(TAG)
        return m ? cx.addElement(cx.elt('Tag', pos, pos + m[0].length)) : -1
      },
    },
  ],
}

/** Colours for code inside fenced blocks. Markdown itself is styled by the live preview. */
export const codeColours = syntaxHighlighting(
  HighlightStyle.define([
    { tag: [t.keyword, t.modifier, t.operatorKeyword, t.controlKeyword], color: 'var(--code-keyword)' },
    { tag: [t.string, t.special(t.string), t.regexp], color: 'var(--code-string)' },
    { tag: [t.number, t.bool, t.null, t.atom], color: 'var(--code-number)' },
    { tag: [t.lineComment, t.blockComment, t.docComment], color: 'var(--lead)', fontStyle: 'italic' },
    {
      tag: [t.function(t.variableName), t.function(t.propertyName), t.typeName, t.className, t.tagName],
      color: 'var(--code-name)',
    },
  ]),
)
