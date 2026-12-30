import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts', 'parity/**/*.test.ts'],
    passWithNoTests: false,
    // The machine is shared by several jobs; override with --maxWorkers.
    maxWorkers: process.env['CI'] ? 4 : 2,
  },
})
