import { defineConfig } from 'vitest/config'

// Password hashing and the sync simulations are slow on a busy computer.
export default defineConfig({ test: { testTimeout: 30_000, hookTimeout: 30_000 } })
