/**
 * A model that plays a script, connected to `VoiceCore` with public names only, and a brain on it. The
 * conversation has the parts of Python's `_portable.Turn`. It stands for `test_gemini_turn.py`'s `_Coach`.
 */
import { tool, ModelChunk, ModelPart, ModelUsage, VoiceCore, type Tool, type ToolChoice } from '../../src/voice/index.ts'
import { historyOf, setVoiceClock, toolsByName } from '../../src/voice/internals.ts'
import type { Session, Speech, SpeechStart, Turn } from '../../src/index.ts'
import type { Clock } from '../../src/internal/clock.ts'
import { currentCall, newCall } from '../../src/internal/context.ts'
import { TurnRun } from '../../src/internal/turn.ts'
import { FakeClock } from '../../parity/runners/fake/clock.ts'
import { z } from 'zod'

export type Part =
  | { type: 'text'; text: string }
  | { type: 'thought'; text: string }
  | { type: 'call'; name: string; args: unknown }
  | { type: 'result'; name: string; value: { result: unknown } | { error: string } }
  | { type: 'other' }
export interface Message { role: 'user' | 'model' | 'results'; parts: Part[] }
export interface Request { tools: ReadonlyMap<string, Tool>; choice: string }

/** A step of the script: a chunk, a wait, a failure, or something that happens there. */
export type Step = ModelChunk | Promise<unknown> | Error | (() => unknown)

const partOf = (raw: Part): ModelPart => {
  if (raw.type === 'text') return new ModelPart({ kind: 'text', raw, text: raw.text })
  if (raw.type === 'call') return new ModelPart({ kind: 'call', raw, call: raw })
  return new ModelPart({ kind: raw.type === 'thought' ? 'thought' : 'other', raw })
}

export const say = (text: string): Part => ({ type: 'text', text })
export const think = (text: string): Part => ({ type: 'thought', text })
export const call = (name: string, args: unknown = {}): Part => ({ type: 'call', name, args })
export const chunk = (...parts: Part[]): ModelChunk => new ModelChunk({ parts: parts.map(partOf) })
export const done = (fields: { malformed?: boolean; usage?: ModelUsage } = {}): ModelChunk => new ModelChunk({ finished: true, ...fields })
/** One answer that speaks, a chunk for each text. */
export const text = (...texts: string[]): Step[] => [...texts.map((t) => chunk(say(t))), done()]
/** One answer that only calls tools. */
export const calls = (...names: string[]): Step[] => [chunk(...names.map((name) => call(name, name === 'show' ? { name: 'glucose' } : {}))), done()]

/** What a model's library does when its signal aborts: throw, end as if finished, or nothing at all. */
export type OnAbort = 'throws' | 'ends' | 'ignores'

export class ScriptedModel {
  /** What each request carried, copied when it was made. */
  readonly requests: Message[][] = []
  readonly choices: string[] = []
  readonly signals: AbortSignal[] = []
  /** Streams that were closed or read to their end. */
  closed = 0
  onAbort: OnAbort = 'throws'
  readonly #answers: Step[][]

  constructor(answers: Step[][]) {
    this.#answers = [...answers]
  }

  async *stream(contents: readonly Message[], choice: string, signal: AbortSignal): AsyncGenerator<ModelChunk> {
    this.requests.push(structuredClone(contents) as Message[])
    this.choices.push(choice)
    this.signals.push(signal)
    const cut = new Promise<'cut'>((resolve) => {
      if (this.onAbort !== 'ignores') signal.addEventListener('abort', () => resolve('cut'), { once: true })
    })
    try {
      for (const step of this.#answers.shift() ?? []) {
        if (step instanceof Error) throw step
        if (typeof step === 'function') await step()
        else if (step instanceof ModelChunk) {
          // The answer of a model that may call nothing.
          yield choice === 'none' ? new ModelChunk({ ...step, parts: step.parts.filter((p) => p.kind !== 'call') }) : step
        } else if ((await Promise.race([step, cut])) === 'cut') {
          if (this.onAbort === 'throws') throw Object.assign(new Error('Request was aborted.'), { name: 'APIUserAbortError' })
          return
        }
      }
    } finally {
      this.closed++
    }
  }
}

export class ScriptedBrain extends VoiceCore<Message, Request> {
  override readonly provider = 'scripted'
  readonly client: ScriptedModel
  toolsRead = 0

  constructor(
    answers: Step[][],
    options: { maxToolHops?: number | undefined; reportSteps?: boolean | undefined; clock?: Clock } = {},
  ) {
    super({ model: 'a-model', ...options })
    this.client = new ScriptedModel(answers)
    setVoiceClock(this, options.clock ?? new FakeClock())
  }

  protected newUserTurn(words: string): Message { return { role: 'user', parts: [say(words)] } }
  protected newModelTurn(parts: Part[]): Message { return { role: 'model', parts } }
  protected newResultsTurn(): Message { return { role: 'results', parts: [] } }
  protected turnParts(turn: Message): Part[] { return [...turn.parts] }
  protected setTurnParts(turn: Message, parts: Part[]): void { turn.parts = parts }
  protected newTextPart(words: string): Part { return say(words) }
  // A thought has words too, as in Gemini.
  protected partText(part: Part): string { return part.type === 'text' || part.type === 'thought' ? part.text : '' }
  protected setPartText(part: Part, words: string): void { (part as { text: string }).text = words }
  protected partIsThought(part: Part): boolean { return part.type === 'thought' }
  protected partIsCall(part: Part): boolean { return part.type === 'call' }

  protected turnRequest(tools: ToolChoice | null): Request {
    this.toolsRead++
    return { tools: toolsByName(this.tools), choice: tools?.mode === 'only' ? `only ${tools.name}` : (tools?.mode ?? 'auto') }
  }
  protected answerNowRequest(request: Request): Request { return { ...request, choice: 'none' } }
  protected requestTools(request: Request): ReadonlyMap<string, Tool> { return request.tools }
  protected callName(called: Part): string { return (called as { name: string }).name }
  protected async run(used: Tool | undefined, called: Part, signal: AbortSignal): Promise<Part> {
    const { name, args } = called as { name: string; args: Record<string, unknown> }
    const value = await this.invokeTool(used, name, signal, () => used!.call(args, { signal }))
    return { type: 'result', name, value }
  }
  protected modelStream(contents: readonly Message[], request: Request, signal: AbortSignal): AsyncGenerator<ModelChunk> {
    return this.client.stream(contents, request.choice, signal)
  }
}

/** `test_gemini_turn.py`'s brain with its tools. `slow` waits for `gate`. */
export class Coach extends ScriptedBrain {
  readonly ran: string[] = []
  gate: PromiseLike<unknown> = Promise.resolve()

  override get tools(): readonly Tool[] {
    return [this.show, this.ping, this.boom, this.lookup, this.slow]
  }

  show = tool({
    name: 'show', description: 'Put a section on screen.', input: z.object({ name: z.enum(['glucose', 'meals']) }),
    run: ({ name }) => (this.ran.push(`show:${name}`), 'shown'),
  })
  ping = tool({ name: 'ping', description: 'Say hello.', run: () => (this.ran.push('ping'), 'pong') })
  boom = tool({ name: 'boom', description: 'Fail.', run: () => { throw new RangeError('kaboom') } })
  lookup = tool({ name: 'lookup', description: 'Read a number.', needsResultNow: true, run: () => (this.ran.push('lookup'), 42) })
  slow = tool({ name: 'slow', description: 'Take a while.', run: async () => (this.ran.push('slow'), await this.gate, 'done') })
}

/** The conversation, a line per message: `model: One |call:ping`. */
export const history = (brain: object): string[] => shown(historyOf(brain) as Message[])
export const shown = (messages: readonly Message[]): string[] =>
  messages.map(({ role, parts }) => `${role}: ${parts.map((part) => {
    if (part.type === 'text') return part.text
    if (part.type === 'thought') return `(${part.text})`
    if (part.type === 'call') return `call:${part.name}`
    if (part.type === 'result') return `${'error' in part.value ? 'error' : 'result'}:${part.name}`
    return '?'
  }).join('|')}`)

export const shape = (speech: readonly Speech[]): string[] =>
  speech.map((s) => (s.type === 'speechStart' ? '[' : s.type === 'speechEnd' ? ']' : s.text))

/** A session of which only the steps are looked at. */
export const quietSession = { canReportSteps: false } as Session
export const steppedSession = (steps: unknown[]): Session =>
  ({ canReportSteps: true, reportStep: (step: unknown) => void steps.push({ ...(step as object), turnId: currentCall()?.turnId ?? null }) }) as unknown as Session

/** Reads all of it, outside of any turn. */
export async function drain(speech: AsyncIterable<Speech>): Promise<string[]> {
  const out: Speech[] = []
  for await (const each of speech) out.push(each)
  return shape(out)
}
export const ask = (brain: VoiceCore<never, never> | Coach | ScriptedBrain, words = 'hello', session = quietSession): Promise<string[]> =>
  drain((brain as Coach).onUserMessage(session, { text: words, language: '' }, null as unknown as Turn))

/** A turn as the adapter runs it: what goes out, and the way to cut it. */
export function startTurn(speak: (turn: Turn) => AsyncIterable<Speech>, turnId = 2) {
  const out: Speech[] = []
  let how = ''
  let error: unknown
  let speechId = 0
  const watchers: ((speech: Speech) => void)[] = []
  const run = new TurnRun({
    turnId,
    context: { ...newCall('s', null), over: null },
    speak,
    onSpeech: (speech) => {
      if (speech.type === 'speechStart') (speech as { -readonly [K in keyof SpeechStart]: SpeechStart[K] }).speechId = ++speechId
      out.push(speech)
      for (const watch of watchers) watch(speech)
    },
    onSettled: (as, why) => { how = as; error = why },
  })
  const finished = run.start()
  return {
    out, finished, cut: () => run.cut(), spoken: () => shape(out),
    onSpeech: (watch: (speech: Speech) => void) => void watchers.push(watch),
    get how() { return how },
    get error() { return error },
  }
}
export const askInTurn = (brain: ScriptedBrain, words = 'hello', session = quietSession, turnId = 2) =>
  startTurn((turn) => brain.onUserMessage(session, { text: words, language: '' }, turn), turnId)

export const gate = () => Promise.withResolvers<void>()
/** Lets every promise go on. */
export const settled = async (rounds = 2): Promise<void> => {
  for (let i = 0; i < rounds; i++) await new Promise((resolve) => setImmediate(resolve))
}
