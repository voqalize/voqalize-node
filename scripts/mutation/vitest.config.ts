import { defineConfig } from 'vitest/config'

/** The tests that say something about src/internal. The others start processes, or read the whole package. */
export default defineConfig({
  test: {
    include: ['test/{internal,unit,direct,wire,hosting}/**/*.test.ts', 'test/{actions-and-events,app-events-table,core,refused-events,schema,session-core}.test.ts'],
    // odd-inputs: its deepest input takes longer than a test may, once every line is instrumented.
    exclude: ['test/unit/cli.test.ts', 'test/hosting/odd-inputs.test.ts'],
  },
})
