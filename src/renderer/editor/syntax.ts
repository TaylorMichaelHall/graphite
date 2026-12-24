import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { tags as t } from '@lezer/highlight'
import type { DelimiterType, MarkdownConfig } from '@lezer/markdown'

const highlight: DelimiterType = { resolve: 'Highlight', mark: 'HighlightMark' }

/** Markdown additions Obsidian users expect: [[links]], ==highlights== and #tags. */
export const journalSyntax: MarkdownConfig = {
  defineNodes: ['WikiLink', 'WikiMark', 'Highlight', 'HighlightMark', 'Tag'],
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
        const m = cx.slice(pos, cx.end).match(/^#[\p{L}\p{N}_/-]*[\p{L}_][\p{L}\p{N}_/-]*/u)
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
