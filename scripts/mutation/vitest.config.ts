import { defineConfig } from 'vitest/config'

/** The tests that say something about src/internal. The others start processes, or read the whole package. */
export default defineConfig({
  test: {
    include: ['test/{internal,unit,direct,wire,hosting}/**/*.test.ts', 'test/{actions-and-events,app-events-table,cli-types,core,refused-events,schema,session-core,unprintable}.test.ts'],
    // They read JSON that is 5000 levels deep. How soon Node runs out of stack there, and how long it
    // takes, is another thing once every line is instrumented.
    exclude: ['test/hosting/{odd-inputs,token}.test.ts', 'test/wire/codec.test.ts'],
  },
})
