import { notImplemented } from '../internal/not-implemented.ts'
import type { StageSpec } from './spec.ts'

/** The spec as the page reads it: with its kits, and without what only the brain needs. */
export function pageSpec(_spec: StageSpec): Record<string, unknown> {
  return notImplemented('pageSpec', 2)
}

/** `pageSpec` as JSON text, for a page without a build step. */
export function renderJson(_spec: StageSpec): string {
  return notImplemented('renderJson', 2)
}

/** The lines that teach the model each cue, for your prompt. */
export function renderPrompt(_spec: StageSpec): string {
  return notImplemented('renderPrompt', 2)
}

/**
 * The page's TypeScript module: the types of the moves, and the spec. `source` and `command` go in
 * its first lines, which say where it comes from.
 */
export function renderTypescript(
  _spec: StageSpec,
  _options: { readonly source: string; readonly command: string },
): string {
  return notImplemented('renderTypescript', 2)
}

/** The brain's TypeScript module: the moves, the types of their arguments, and `SPEC`. */
export function renderBrain(
  _spec: StageSpec,
  _options: { readonly source: string; readonly command: string },
): string {
  return notImplemented('renderBrain', 2)
}
