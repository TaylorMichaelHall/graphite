import { afterAll } from 'vitest'
import { simulate } from './fleet.ts'
import { cleanup } from './helpers.ts'

afterAll(cleanup)
simulate([3, 7, 11, 15, 19])
