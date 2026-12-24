import { afterAll } from 'vitest'
import { simulate } from './fleet.ts'
import { cleanup } from './helpers.ts'

afterAll(cleanup)
simulate([4, 8, 12, 16, 20])
