/** What Python's conformance kit prints (`parity/python/conformance_texts.py`). */
import { readFileSync } from 'node:fs'
import { generatedPath } from '../../parity/runners/bench.ts'

interface Row {
  readonly name: string
  readonly passed: boolean
  readonly duration_s: number
  readonly error?: string
  readonly skipped?: boolean
  readonly skip_reason?: string | null
}

export interface KitTexts {
  readonly catalog: readonly { name: string; description: string; requiresReference: boolean; tags: string[] }[]
  readonly reports: readonly { readonly results: readonly Row[]; readonly summary: string }[]
  readonly skips: { readonly noGrammar: string; readonly grammarOff: string; readonly authOff: string }
  readonly checks: Readonly<Record<string, string>>
  readonly urls: readonly { readonly url: string; readonly dialled: string }[]
  readonly numbers: readonly { readonly text: string; readonly float: string | null; readonly int: string | null }[]
  readonly badUrls: readonly { readonly url: string; readonly error: string }[]
  readonly closes: readonly { code: number | null; reason: string; closedHere: boolean; name: string; text: string }[]
}

export const python = JSON.parse(readFileSync(generatedPath('conformance', 'texts.json'), 'utf8')) as KitTexts
