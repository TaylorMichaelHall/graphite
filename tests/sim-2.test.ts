import { afterAll } from 'vitest'
import { simulate } from './fleet.ts'
import { cleanup } from './helpers.ts'

afterAll(cleanup)
simulate([2, 6, 10, 14, 18])
