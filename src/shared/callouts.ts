export type CalloutColor = 'blue' | 'teal' | 'green' | 'orange' | 'red' | 'purple' | 'gray'
export type CalloutIcon = 'pencil' | 'lines' | 'info' | 'check' | 'bulb' | 'question' | 'warning' | 'cross' | 'quote'

/** Obsidian's callout types, with their other names. */
const TYPES: [names: string, color: CalloutColor, icon: CalloutIcon][] = [
  ['note', 'blue', 'pencil'],
  ['abstract summary tldr', 'teal', 'lines'],
  ['info', 'blue', 'info'],
  ['todo', 'blue', 'check'],
  ['tip hint important', 'teal', 'bulb'],
  ['success check done', 'green', 'check'],
  ['question help faq', 'orange', 'question'],
  ['warning caution attention', 'orange', 'warning'],
  ['failure fail missing', 'red', 'cross'],
  ['danger error', 'red', 'warning'],
  ['bug', 'red', 'cross'],
  ['example', 'purple', 'lines'],
  ['quote cite', 'gray', 'quote'],
]
const BY_NAME = new Map(TYPES.flatMap(([names, color, icon]) => names.split(' ').map((n) => [n, { color, icon }])))

export const CALLOUT_TYPES = TYPES.map(([names]) => names.split(' ')[0]!)

export interface Callout {
  type: string
  color: CalloutColor
  icon: CalloutIcon
  /** What was written after the type, or ''. */
  title: string
  /** Shown when no title was written. */
  name: string
  /** '-' starts closed, '+' starts open, '' can't be closed. */
  fold: '' | '+' | '-'
  /** How long the [!type] part is, with its fold sign and the space after it. */
  length: number
}

/** Reads the first line of a quote, without its ">", as the head of a callout. */
export function parseCallout(line: string): Callout | null {
  const m = line.match(/^\[!([^[\]\n]+)\]([+-]?)(?:[ \t]+|$)/)
  if (!m) return null
  const type = m[1]!.split('|')[0]!.trim().toLowerCase()
  if (!type) return null
  return {
    type,
    // A type Obsidian doesn't know looks like a note, as it does there.
    ...(BY_NAME.get(type) ?? BY_NAME.get('note')!),
    title: line.slice(m[0].length).trim(),
    name: type[0]!.toUpperCase() + type.slice(1).replace(/-/g, ' '),
    fold: m[2] as Callout['fold'],
    length: m[0].length,
  }
}
