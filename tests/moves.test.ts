import { expect, test } from 'vitest'
import { filesIn, movable, planMove } from '../src/shared/moves.ts'

const paths = ['top.md', 'a/one.md', 'a/two.md', 'a/deep/three.md', 'a/.keep', 'ab/x.md', 'b/one.md', 'b/.keep']
const file = (path: string) => ({ path, folder: false })
const folder = (path: string) => ({ path, folder: true })

test('moves files and folders together, keeping what’s inside', () => {
  expect(planMove(paths, [file('top.md'), folder('a/deep'), file('a/deep/three.md')], 'ab')).toEqual([
    ['top.md', 'ab/top.md'],
    ['a/deep/three.md', 'ab/deep/three.md'],
  ])
  expect(planMove(paths, [folder('a')], 'ab')).toHaveLength(4)
  expect(planMove(paths, [file('a/one.md')], '')).toEqual([['a/one.md', 'one.md']])
})

test('ignores moves that go nowhere or into themselves', () => {
  expect(movable([folder('a')], 'a')).toEqual([])
  expect(movable([folder('a')], 'a/deep')).toEqual([])
  expect(movable([folder('a')], 'ab')).toHaveLength(1)
  expect(movable([file('a/one.md'), file('top.md')], 'a')).toEqual([file('top.md')])
})

test('counts each file once', () => {
  expect(filesIn(paths, [folder('a'), folder('a/deep'), file('a/one.md'), file('top.md')])).toHaveLength(5)
})
