import { defineConfig } from 'vitest/config'

/** The tests that say something about src/internal. The others start processes, or read the whole package. */
export default defineConfig({
  test: {
    include: ['test/{internal,unit,direct,wire,hosting}/**/*.test.ts', 'test/{actions-and-events,app-events-table,core,refused-events,schema,session-core}.test.ts'],
    exclude: ['test/unit/cli.test.ts'],
  },
})
