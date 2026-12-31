/**
 * Stage Specs, good and broken, written and random, against what Python makes of each
 * (`parity/python/stage_specs.py`). For more random ones, run that script with another seed and more
 * times, and then this file.
 */
import { expect, test } from 'vitest'
import { checkSpec, loadSpec, renderJson } from '../../../src/stage/index.ts'
import { readGenerated } from '../../support/python-text.ts'

interface PythonError {
  readonly loc: readonly string[]
  readonly type: string
  readonly msg: string
}
type Python =
  | { readonly canonical: string; readonly sha256: string; readonly page: string; readonly check: readonly string[] }
  | { readonly errors: readonly PythonError[] | null }

const { cases } = readGenerated<{ cases: readonly { text: string; python: Python }[] }>('stage_specs.json')
const good = cases.filter(({ python }) => 'canonical' in python)
const bad = cases.filter(({ python }) => 'errors' in python)

/** The words of pydantic for a value from Python's own code, and for the same value from a JSON text. */
const PYTHON_WORDS: readonly (readonly [RegExp, string])[] = [
  [/^Input should be a valid tuple$/, 'Input should be a valid array'],
  [/^Input should be a valid dictionary.*$/, 'Input should be an object'],
]

function refusal(text: string): string {
  try {
    loadSpec(text)
  } catch (error) {
    expect(error).toBeInstanceOf(RangeError)
    return (error as RangeError).message
  }
  return 'it was taken'
}

/**
 * An error in the use of a kit, or in a part that the spec shares with a kit: Python says it without the
 * place of that kit or part. Node says where it is.
 */
const PLACES = [/^kits\.\d+(?=\.|: )/, /^kits\.\d+\.events\.(?:view|cart|listing)\.[a-z]+(?=\.|: )/, /^(?:moves|slices|events)\.\d+(?=\.|: )/]

function withoutPlace(message: string, pattern: RegExp): string {
  const place = pattern.exec(message)?.[0] ?? '?'
  return message.split('\n').map((line) => (line.startsWith(place) ? line.slice(place.length).replace(/^(?:\.|: )/, '') : line)).join('\n')
}

test('there are enough of both', () => {
  expect([good.length > 250, bad.length > 1000]).toEqual([true, true])
})

test('a good spec has the text, the hash, the page and the findings that Python gives it', () => {
  for (const { text, python } of good) {
    const spec = loadSpec(text)
    const got = { canonical: spec.canonical(), sha256: spec.sha256, page: renderJson(spec), check: checkSpec(spec).map(String) }
    expect(got, text).toEqual(python)
  }
})

test('a broken spec has the errors that Python gives it, each with its path', () => {
  const wrong: unknown[] = []
  for (const { text, python } of bad) {
    const { errors } = python as { errors: readonly PythonError[] | null }
    const got = refusal(text)
    if (errors === null) {
      expect(got, text).toMatch(/^(kits|moves|slices|events): Input should be a valid array$/)
    } else if (errors[0]!.type === 'json_invalid') {
      // The reasons are for a person; where they stand is not always the same character.
      expect(got, text).toMatch(/^Invalid JSON: .+ at line \d+ column \d+$/)
    } else {
      const lines = errors.map(({ loc, msg }) => {
        const said = PYTHON_WORDS.reduce((words, [python, node]) => words.replace(python, node), msg)
        return loc.length === 0 ? said : `${loc.join('.')}: ${said}`
      })
      const want = lines.join('\n')
      const same = got === want || (text.includes('kits') && PLACES.some((place) => withoutPlace(got, place) === want))
      if (!same) wrong.push({ text, got, want })
    }
  }
  expect(wrong).toEqual([])
})
