import { LanguageDescription } from '@codemirror/language'
import { languages } from '@codemirror/language-data'

/** Names people write that the language list doesn't have. */
const ALSO: Record<string, string> = {
  console: 'shell',
  'shell-session': 'shell',
  fish: 'shell',
  golang: 'go',
  jsonc: 'json',
  python3: 'python',
  docker: 'dockerfile',
  conf: 'ini',
  env: 'ini',
}
const PLAIN = new Set(['text', 'txt', 'plain', 'plaintext'])

/** The language named after the ``` of a block: by name, or by file extension, as in ```py. */
export function findLanguage(info: string): LanguageDescription | null {
  const name = info
    .trim()
    .match(/^[^\s{,:]+/)?.[0]
    .toLowerCase()
  if (!name || PLAIN.has(name)) return null
  return (
    LanguageDescription.matchLanguageName(languages, Object.hasOwn(ALSO, name) ? ALSO[name]! : name, false) ??
    languages.find((l) => l.extensions.includes(name)) ??
    null
  )
}
