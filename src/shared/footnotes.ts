export interface Footnotes {
  /** Where each [^label]: is, and what it says. */
  notes: Map<string, { from: number; text: string }>
  /** Where each [^label] is first used. */
  refs: Map<string, number>
}

export const FOOTNOTE = /^\[\^([^\]\s]+)\]:[ \t]?/

export function findFootnotes(text: string): Footnotes {
  const out: Footnotes = { notes: new Map(), refs: new Map() }
  for (const m of text.matchAll(/^([> \t]*)\[\^([^\]\s]+)\]:[ \t]?(.*)$|\[\^([^\]\s]+)\]/gm)) {
    if (m[2] !== undefined) {
      const label = m[2].toLowerCase()
      if (!out.notes.has(label)) out.notes.set(label, { from: m.index + m[1]!.length, text: m[3]! })
    } else {
      const label = m[4]!.toLowerCase()
      if (!out.refs.has(label)) out.refs.set(label, m.index)
    }
  }
  return out
}
