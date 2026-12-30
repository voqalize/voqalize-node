import { defineConfig } from 'vitest/config'

/** The tests of src/internal alone: no socket and nothing that needs the bench. */
export default defineConfig({
  test: { include: ['test/internal/**/*.test.ts', 'test/unit/**/*.test.ts', 'test/direct/**/*.test.ts', 'test/session-core.test.ts'] },
})
