import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, onTestFinished, test } from 'vitest'
import { inputsHash, recordState, whyOld } from './state.ts'

/** A small repo whose results are of its files. */
function repo(): { root: string; write: (file: string, text: string) => void } {
  const root = mkdtempSync(join(tmpdir(), 'state-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const write = (file: string, text: string): void => {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), text)
  }
  for (const file of ['src/internal/turn.ts', 'parity/PIN', 'parity/python/relay.py', 'parity/results/calls.json']) write(file, 'a')
  recordState(inputsHash(root), root)
  return { root, write }
}

test('results of the files as they are now may be judged, and missing ones are for the judge', () => {
  const { root, write } = repo()
  expect(whyOld(root)).toBeNull()
  write('test/x.test.ts', 'not an input')
  write('src/internal/turn.ts', 'a') // written again, and the same
  expect(whyOld(root)).toBeNull()
  rmSync(join(root, 'parity/results'), { recursive: true })
  expect(whyOld(root)).toBeNull()
})

test.each<[string, string, string]>([
  ['a file of src/ that changed', 'src/internal/turn.ts', 'older'],
  ['a new file in src/', 'src/new.ts', 'older'],
  ['another relay', 'parity/python/relay.py', 'older'],
  ['another Python', 'parity/PIN', 'older'],
  ['a result put there by hand', 'parity/results/calls.json', 'not the file that the runs wrote'],
])('%s is refused', (_, file, why) => {
  const { root, write } = repo()
  write(file, 'b')
  expect(whyOld(root)).toContain(why)
})

test('a file that is gone, and results nobody vouches for, are refused', () => {
  const { root } = repo()
  rmSync(join(root, 'src/internal/turn.ts'))
  expect(whyOld(root)).toContain('older')
  rmSync(join(root, 'parity/results-calls'), { recursive: true })
  expect(whyOld(root)).toContain('nothing says')
})
