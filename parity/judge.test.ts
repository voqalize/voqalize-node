import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, onTestFinished, test } from 'vitest'
import { judgeArgs, pythonResults, stampPython } from './judge.ts'

test('Python\'s results are used only at the pin they were made at', () => {
  const shared = mkdtempSync(join(tmpdir(), 'shared-'))
  onTestFinished(() => rmSync(shared, { recursive: true }))
  const mine = join(shared, 'results', 'python')
  stampPython(shared, 'a') // no results yet: nothing to mark
  mkdirSync(mine, { recursive: true })
  expect(pythonResults(shared, 'a')).not.toBe(mine) // made by nobody knows which

  stampPython(shared, 'a')
  expect(pythonResults(shared, 'a')).toBe(mine)
  expect(pythonResults(shared, 'b')).not.toBe(mine)

  stampPython(shared, '') // a new run began, and did not end
  expect(pythonResults(shared, 'a')).not.toBe(mine)
})

test('the judge is told which results of Python to read', () => {
  const args = judgeArgs('/shared', '/shared/results/none')
  expect(args[args.indexOf('-python-results') + 1]).toBe('/shared/results/none')
})
