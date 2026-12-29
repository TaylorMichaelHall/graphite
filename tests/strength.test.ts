import { expect, test } from 'vitest'
import { weakness } from '../src/shared/strength.ts'

test('warns about passwords that are easy to guess', () => {
  for (const p of ['password123', 'P@ssw0rd!', 'qwertyuiop', 'taylor1990', 'aaaaaaaaaaaa', '12/25/1990', 'graphite1'])
    expect(weakness(p), p).toMatch(/^This password is weak\. .*unrelated words/)
  expect(weakness('password123')).toContain('commonly used')
})

test('accepts ones that aren’t', () => {
  for (const p of ['correct horse battery', 'tomato lamp river', 'xk7!pQ2mvR', 'välkommen till min dagbok'])
    expect(weakness(p), p).toBeNull()
})
