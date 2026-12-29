import { ZxcvbnFactory } from '@zxcvbn-ts/core'
import * as common from '@zxcvbn-ts/language-common'
import * as en from '@zxcvbn-ts/language-en'

// The word lists are large, so only load this file when someone is choosing a password.
const checker = new ZxcvbnFactory({
  dictionary: { ...common.dictionary, ...en.dictionary },
  graphs: common.adjacencyGraphs,
  translations: en.translations,
})

/** What's wrong with a password that could be guessed in under 100 million tries, or null if it's fine. */
export function weakness(password: string): string | null {
  const { score, feedback } = checker.check(password, ['graphite'])
  if (score >= 3) return null
  return ['This password is weak.', feedback.warning, 'A few unrelated words would be much harder to guess.']
    .filter(Boolean)
    .join(' ')
}
