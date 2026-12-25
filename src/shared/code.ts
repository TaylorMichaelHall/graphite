import { tags as t } from '@lezer/highlight'

/** The kinds of thing coloured in code, here and in exports. */
export const CODE_KINDS = {
  keyword: [t.keyword, t.modifier, t.operatorKeyword, t.controlKeyword],
  string: [t.string, t.special(t.string), t.regexp],
  number: [t.number, t.bool, t.null, t.atom],
  comment: [t.lineComment, t.blockComment, t.docComment],
  name: [t.function(t.variableName), t.function(t.propertyName), t.typeName, t.className, t.tagName],
}
export type CodeKind = keyof typeof CODE_KINDS

export const CODE_COLORS: Record<'light' | 'dark', Record<CodeKind, string>> = {
  light: { keyword: '#7a3e9d', string: '#14604a', number: '#a04a12', comment: '#5d676d', name: '#1f5b94' },
  dark: { keyword: '#d3a5ee', string: '#8fd0b0', number: '#ecb48a', comment: '#9aa5ac', name: '#93bfe8' },
}
