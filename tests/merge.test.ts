import { expect, test } from 'vitest'
import { mergeJson, mergeText } from '../src/core/merge.ts'
import { LinkResolver, parseWikiLinks } from '../src/shared/links.ts'
import { checkName } from '../src/shared/paths.ts'

test('edits to different lines combine', () => {
  expect(mergeText('a\nb\nc', 'A\nb\nc', 'a\nb\nC')).toBe('A\nb\nC')
})
test('edits to different words of one paragraph combine', () => {
  expect(mergeText('the cat sat on the mat', 'the black cat sat on the mat', 'the cat sat on the red mat')).toBe(
    'the black cat sat on the red mat',
  )
})
test('both appends to a daily note survive', () => {
  expect(mergeText('# Day\n', '# Day\nmorning\n', '# Day\nevening\n')).toBe('# Day\nmorning\nevening\n')
})
test('rewrites of the same words keep both', () => {
  const m = mergeText('I felt fine', 'I felt great', 'I felt awful')
  expect(m).toContain('great')
  expect(m).toContain('awful')
})
test('two notes with no shared history keep shared lines once', () => {
  expect(mergeText(null, '# T\n\nfrom laptop\n', '# T\n\nfrom desktop\n')).toBe('# T\n\nfrom laptop\nfrom desktop\n')
})
test('a further-along copy of the same line wins', () => {
  expect(mergeText('', 'I went', 'I went to the shop')).toBe('I went to the shop')
})
test('a line that is only a fragment of another is still kept', () => {
  expect(mergeText('', 'Call Ann', 'Call Anne back')).toBe('Call Ann\nCall Anne back')
  expect(mergeText(null, 'at', 'the cat sat')).toBe('at\nthe cat sat')
})
test('deletion against an edit keeps the edit', () => {
  expect(mergeText('a\nb\nc', 'a\nc', 'a\nb2\nc')).toBe('a\nb2\nc')
})
test('settings merge by key', () => {
  const m = JSON.parse(mergeJson('{"a":1,"b":1,"c":1}', '{"a":2,"b":1,"c":5}', '{"a":1,"b":2,"c":6}'))
  expect(m).toEqual({ a: 2, b: 2, c: 6 })
  expect(JSON.parse(mergeJson(null, '{"a":1,"b":1}', '{"b":2}'))).toEqual({ a: 1, b: 2 })
})
test('link parsing and resolution', () => {
  const [l, e] = parseWikiLinks('see [[Note#Top|that]] and ![[pic.png]]')
  expect(l).toMatchObject({ target: 'Note', heading: 'Top', alias: 'that', embed: false })
  expect(e).toMatchObject({ target: 'pic.png', embed: true })
  const r = new LinkResolver(['a/deep/Note.md', 'b/Note.md', 'Other.md', 'x/pic.png'])
  expect(r.resolve('note')).toBe('b/Note.md')
  expect(r.resolve('deep/Note')).toBe('a/deep/Note.md')
  expect(r.resolve('pic.png')).toBe('x/pic.png')
  expect(r.resolve('nope')).toBeNull()
  expect(r.linkText('a/deep/Note.md')).toBe('a/deep/Note')
  expect(r.linkText('Other.md')).toBe('Other')
})
test('names', () => {
  expect(checkName(' a / b ')).toBe('a/b')
  expect(() => checkName('a/../b')).toThrow()
  expect(() => checkName('a|b')).toThrow()
})
