/**
 * Random orders of everything that can happen to a Stage, against what Python does: moves, cues, messages of the page,
 * turns, time, and callbacks that call the Stage back. `parity/python/stage_random.py` makes the cases.
 */
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { generatedPath } from '../../../parity/runners/bench.ts'
import { JsonObject, parseJson, stringifyJson, type Json } from '../../../parity/runners/lossless.ts'
import { loadStageSdk } from '../../../parity/runners/scripted/sdk.ts'
import { readCase, runCase, type StageCaseResult } from '../../../parity/runners/stage.ts'

/** Lines in which Python writes words that the page chose. Node writes them without, and all of it at DEBUG after that. */
const PAGE_WORDS: readonly (readonly [RegExp, string])[] = [
  [/^(WARNING stage: the page runs )contract \d+ \(r\)(, this brain 1)$/, '$1another contract$2'],
  [/^(WARNING stage: no )event '.*'( in the spec; ignored)$/, '$1such event$2'],
  [/^(INFO stage: c\d+ answered as )\S+(, minted for \S+)$/, '$1another move$2'],
  [/^(INFO stage: result for )\S+ \(\S+\) unknown(; ignored)$/, '$1an unknown call$2'],
  [/^(INFO stage: result for c\d+) \(\S+\)( after it was answered; ignored)$/, '$1$2'],
  [/^(INFO stage: c\d+ \S+ -> \w+(?: \(late\))? refused )\['.*'\]( \[\d[^\]]*\])$/, '$1arguments$2'],
]

function asNode(line: string): string[] {
  const [found, short] = PAGE_WORDS.find(([pattern]) => pattern.test(line)) ?? []
  return found === undefined ? [line] : [line.replace(found, short!), line.replace(/^\S+/, 'DEBUG')]
}

/** What was said is at DEBUG in Node. Which lines those are, layer 4 of the bench pins. */
const sameLine = (node: string | undefined, python: string | undefined): boolean =>
  node === python || (python?.startsWith('INFO ') === true && node === python.replace('INFO', 'DEBUG'))

function firstDifference(node: StageCaseResult, python: StageCaseResult): string | null {
  for (const [i, { events, log }] of python.steps.entries()) {
    const step = { events, log: log.flatMap(asNode) }
    const got = node.steps[i]!
    for (const [what, same] of [['events', (a, b) => a === b], ['log', sameLine]] as [('events' | 'log'), typeof sameLine][]) {
      for (let n = 0; n < Math.max(got[what].length, step[what].length); n++) {
        const [a, b] = [got[what][n], step[what][n]]
        if (!same(a, b)) return `${python.name}, step ${i + 1}, ${what} ${n + 1}:\n  Node   ${a}\n  Python ${b}`
      }
    }
  }
  return null
}

test('random cases go as in Python', async () => {
  const text = readFileSync(generatedPath('stage_random.json'), 'utf8')
  const cases = (parseJson(text) as JsonObject).get('cases') as Json[]
  const { results } = JSON.parse(text) as { results: StageCaseResult[] }
  const sdk = await loadStageSdk()
  const differences: string[] = []
  for (const [i, json] of cases.entries()) {
    const python = results[i]!
    const difference = firstDifference(await runCase(sdk, readCase(stringifyJson(json), python.name)), python)
    if (difference !== null) differences.push(difference)
  }
  expect(differences.length, differences.slice(0, 8).join('\n')).toBe(0)
  expect(results.length).toBeGreaterThanOrEqual(600)
}, 120_000)
