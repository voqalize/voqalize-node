/** A Stage with a clock moved by hand, and the messages of a page. */
import { SpeechChunk, SpeechEnd, SpeechStart, type Speech } from '../../src/index.ts'
import {
  Move,
  Stage,
  type RawCue,
  type StageCue,
  type StageEvent,
  type StageMove,
  type StageOptions,
  type StageProgress,
  type StageResult,
} from '../../src/stage/index.ts'

export const MOVES = [
  new Move({ id: 'core.show', verb: 'show', class: 'look', args: ['target'] }),
  new Move({ id: 'core.page', verb: 'page', class: 'navigate', args: ['path'] }),
  new Move({ id: 'shop.filter', verb: 'filter', class: 'reversible', args: ['facet', 'value'] }),
  new Move({ id: 'cart.add', verb: null, class: 'confirmed', args: ['product'] }),
] as const

export type Sent = StageCue | StageMove

export function makeStage(options: Partial<StageOptions> = {}, Kind: typeof Stage = Stage) {
  const sent: Sent[] = []
  const clock = { ms: 100_000 }
  const stage = new Kind({ dispatch: (action) => void sent.push(action as Sent), moves: MOVES, clock: () => clock.ms, ...options })
  return { stage, sent, clock }
}

export const cuesOf = (sent: readonly Sent[]): StageCue[] => sent.filter((action): action is StageCue => action.command === 'stage_cue')

type Fields<T> = Partial<Omit<T, 'type'>>

export const resultEvent = (callRef: string, move: string, more: Fields<StageResult> = {}) => ({
  event: 'stage_result' as const,
  payload: {
    type: 'stageResult', callRef, move, outcome: 'applied', detail: null, refused: [], moved: false, ms: 0, fired: null,
    receivedMs: null, queuedMs: null, firedMs: null, ringedMs: null, lagMs: null, late: false, ...more,
  } satisfies StageResult,
})

export const progressEvent = (callRef: string, move: string, phase: StageProgress['phase'], ms = 0) => ({
  event: 'stage_progress' as const,
  payload: { type: 'stageProgress', callRef, move, phase, ms } satisfies StageProgress,
})

export const stageEvent = (name: string, data: Record<string, unknown> = {}, by: StageEvent['by'] = 'visitor'): StageEvent => ({
  name, by, data, callRef: null,
})

export const pageEvent = (...args: Parameters<typeof stageEvent>) => ({ event: 'stage_event' as const, payload: stageEvent(...args) })

/** What the page sent, as `onRtvi` gets it. */
export const message = (event: string, payload: unknown) => ({ type: 'ui-event' as const, id: null, data: { event, payload } })

export const rawCue = (verb: string, args: readonly string[], more: Partial<RawCue> = {}): RawCue => ({
  verb, args, at: '', before: 0, unit: 0, auto: false, resolved: null, sentence: '', ...more,
})

/** One piece of speech for each list of chunks. */
export async function* speech(...units: readonly (readonly string[])[]): AsyncGenerator<Speech, void, void> {
  for (const chunks of units) {
    yield new SpeechStart()
    for (const chunk of chunks) yield new SpeechChunk(chunk)
    yield new SpeechEnd()
  }
}

/** Lets the Stage read a turn. Gives what is left of it. */
export async function say(stage: Stage, ...units: readonly (readonly string[])[]): Promise<{ readonly text: string; readonly kinds: string[] }> {
  let text = ''
  const kinds: string[] = []
  for await (const piece of stage.cued(speech(...units))) {
    if (piece.type === 'speechChunk') text += piece.text
    else kinds.push(piece.type)
  }
  return { text, kinds }
}
