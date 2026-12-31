/**
 * Port of `unit/stage/test_example.py`, whose example is the spec `shop`. Python's two files made from it are compared
 * in `spec-python.test.ts`; the brain itself is `test/examples/shop-brain.ts`, which the type check compiles.
 */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, test } from 'vitest'
import { REPO_ROOT } from '../../../parity/runners/bench.ts'
import { checkSpec, loadSpec, renderBrain, type MoveSet } from '../../../src/stage/index.ts'
import { temporaryFolder } from '../../support/cli.ts'
import { cuesOf, makeStage, say } from '../../support/stage.ts'

test('the moves made from the example are what its brain needs', async () => {
  const spec = loadSpec(join(REPO_ROOT, 'parity/stage/specs/shop.json'))
  expect(checkSpec(spec)).toEqual([])
  const file = join(temporaryFolder(), 'moves.ts')
  const text = renderBrain(spec, { source: 's.json', command: 'c' })
  writeFileSync(file, text.replaceAll('@voqalize/agent-sdk/stage', pathToFileURL(join(REPO_ROOT, 'src/stage/index.ts')).href))
  const made = (await import(pathToFileURL(file).href)) as { MOVES: MoveSet; PROMPT_LINES: readonly string[] }
  expect([...made.MOVES].map(({ id }) => id).sort()).toEqual(['commerce.cart_add', 'commerce.compare', 'commerce.filter', 'core.show'])
  const prompt = made.PROMPT_LINES.join('\n')
  for (const cue of ['{show: Heading}', '{filter: Facet | Option}', '{compare: 1 | 3}']) expect(prompt).toContain(cue)

  const { stage, sent } = makeStage({ moves: made.MOVES })
  await say(stage, ['{compare: 1 | 3} These two are close.'])
  expect(cuesOf(sent)).toMatchObject([{ move: 'commerce.compare', args: ['1', '3'] }])
})
