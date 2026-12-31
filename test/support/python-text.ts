/** What the tests of the text rules share: Python counts code points, and its data holds ranges of them. */
import { readFileSync } from 'node:fs'
import { generatedPath } from '../../parity/runners/bench.ts'

export function readGenerated<T>(name: string): T {
  return JSON.parse(readFileSync(generatedPath(name), 'utf8')) as T
}

/** The UTF-16 index of the character that Python counts as number `position`. */
export function utf16Index(text: string, position: number): number {
  let index = 0
  for (let i = 0; i < position; i++) index += text.codePointAt(index)! > 0xffff ? 2 : 1
  return index
}

/** Looks a code point up in a list of where the answer changes: first yes, first no, and so on. */
export function* answers(changes: readonly number[]): Generator<boolean, never> {
  let next = 0
  for (let code = 0; ; code++) {
    if (code === changes[next]) next++
    yield next % 2 === 1
  }
}
