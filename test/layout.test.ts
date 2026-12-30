import { expect, test } from 'vitest'
import { existsSync } from 'node:fs'
import { REPO_ROOT, RESULTS_DIR } from '../parity/runners/shared.ts'

test('the bench helpers find this repo', () => {
  expect(existsSync(`${REPO_ROOT}/package.json`)).toBe(true)
  expect(RESULTS_DIR).toBe(`${REPO_ROOT}/parity/results`)
})
