import { afterAll } from 'vitest'
import { simulate } from './fleet.ts'
import { cleanup } from './helpers.ts'

afterAll(cleanup)
simulate([1, 5, 9, 13, 17])
