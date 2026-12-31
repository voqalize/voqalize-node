/**
 * A Stage that is not one: it plays back what Python's did in a case. It makes the recorded callbacks
 * and returns the recorded values as the SDK's own objects, so that the runner has to write down the
 * same events again. This proves the runner without a line of the SDK, for every case there is.
 */
import type { StageSdk, StageTypes } from '../scripted/sdk.ts'
import { SpeechChunk, SpeechEnd, SpeechStart, type Speech } from '../../../src/events.ts'
import { JsonObject, parseJson, toPlain } from '../lossless.ts'
import { camel } from '../scripted/brain.ts'

type Plain = Record<string, unknown>
type Entry = { readonly event: string } | { readonly log: string } | 'end of step'

/** The SDK's own names and tags for a value as the bench writes it. */
function asSdk(value: unknown, type?: string): Plain {
  const own = Object.entries(value as Plain).map(([key, v]) => [camel(key), v] as const)
  return { ...(type !== undefined && { type }), ...Object.fromEntries(own) }
}
const result = (value: unknown): Plain => asSdk(value, 'stageResult')

export function replaySdk(steps: readonly JsonObject[], expect: (step: JsonObject) => { events: string[]; log: string[] }): StageSdk {
  let sink: Parameters<StageSdk['capture']>[0] = null
  let options: StageTypes.StageOptions | undefined
  const entries: Entry[] = steps.flatMap((step): Entry[] => {
    const { events, log } = expect(step)
    const made: Entry[] = events.map((event) => ({ event }))
    // The lines come from the Stage, so after the page's message was read.
    made.splice(events[0]?.startsWith('parsed ') === true ? 1 : 0, 0, ...log.map((line) => ({ log: line })))
    return [...made, 'end of step']
  })

  /** The next event of this step, without taking it. Gives out the log lines before it. */
  const peek = (): string | null => {
    for (let next = entries[0]; ; next = entries[0]) {
      if (next === undefined || next === 'end of step') return null
      if ('event' in next) return next.event
      entries.shift()
      const [, level, message] = /^(\w+) (.*)$/s.exec(next.log)!
      sink?.(level as 'INFO', message!)
    }
  }
  const begin = (): void => {
    while (entries[0] === 'end of step') entries.shift()
    const event = peek()
    if (event?.startsWith('nested ') === true && !event.startsWith('nested return ')) entries.shift()
  }

  const move = (id: unknown): StageTypes.Move => ({ id }) as StageTypes.Move
  const landing = (value: Plain): StageTypes.Landing =>
    ({ ...asSdk(value), move: move(value['move']), result: value['result'] === null ? null : result(value['result']) }) as never
  const parsed = (json: string): Plain => toPlain(parseJson(json)) as Plain

  /** Makes one recorded callback. What the runner writes about one that throws is not for us to play. */
  const call = (event: string): void => {
    try {
      callback(event)
    } catch (error) {
      while (peek() !== null) entries.shift()
      throw error
    }
  }
  const callback = (event: string): void => {
    const [, name, rest] = /^(\w+) (.*)$/s.exec(event)!
    const json = rest!.split(/ -> /)[0]!
    switch (name) {
      case 'dispatch': {
        const [, command, payload] = /^(\S+) (.*)$/s.exec(rest!)!
        return options!.dispatch({ type: 'action', command: command!, payload: parsed(payload!) })
      }
      case 'resolve': {
        const value = parsed(json)
        return void options!.resolve!(move(value['move']), value['args'] as string[])
      }
      case 'backstop': {
        const value = parsed(json)
        return void options!.backstop!(value['sentence'] as string, value['index'] as number, value['placed'] as never)
      }
      case 'on_drop': {
        const value = parsed(rest!)
        return options!.onDrop!(asSdk(value['cue']) as never, value['why'] as never)
      }
      case 'on_progress':
        return options!.onProgress!(asSdk(parsed(rest!), 'stageProgress') as never)
      case 'on_unkept': {
        const value = parsed(rest!)
        return options!.onUnkept!(move(value['move']), value['phrase'] as string, value['sentence'] as string)
      }
      case 'on_landed':
        return void options!.onLanded!(landing(parsed(json)))
      default:
        throw new Error(`the replay does not know the event ${event}`)
    }
  }

  /** Plays until something is returned. Undefined at the end of the step. */
  const play = (special: (event: string) => boolean = () => false): unknown => {
    begin()
    for (let event = peek(); event !== null; event = peek()) {
      entries.shift()
      const returned = /^(?:nested )?return (.*)$/s.exec(event)?.[1]
      if (returned !== undefined) return toPlain(parseJson(returned))
      const raised = /^raised (\w+) (.*)$/s.exec(event)
      if (raised !== null) throw Object.assign(new Error(parsed(raised[2]!) as never), { name: raised[1] })
      if (!special(event)) call(event)
    }
    return undefined
  }
  const many = (make: (value: Plain) => unknown) => () => (play() as Plain[]).map(make)
  const running = (value: Plain): unknown => ({ ...asSdk(value), move: move(value['move']) })

  let state: Plain = {}
  class ReplayStage {
    constructor(given: StageTypes.StageOptions) {
      options = given
    }
    async *cued(source: AsyncIterable<Speech>): AsyncGenerator<Speech, void, void> {
      const input = source[Symbol.asyncIterator]()
      begin()
      for (let event = peek(); event !== null; event = peek()) {
        entries.shift()
        if (event.startsWith('in ')) await input.next()
        else if (event === 'speak start') yield new SpeechStart()
        else if (event === 'speak end') yield new SpeechEnd()
        else if (event.startsWith('speak chunk ')) yield new SpeechChunk(parsed(event.slice('speak chunk '.length)) as never)
        else call(event)
      }
      await input.next()
    }
    send(): unknown {
      const next = play()
      const refusal = next as Plain | null
      if (refusal !== null && typeof refusal === 'object') {
        if (refusal['error'] === 'unknown_move') throw new RangeError('no such move')
        const { message, call_ref, why, move: id } = refusal
        throw Object.assign(new Error(message as string), { name: 'Refused', callRef: call_ref, why, move: id })
      }
      return next
    }
    cue = (): unknown => play()
    handle(event: { event: string }): unknown {
      const [kind, value] = Object.entries((play() ?? {}) as Plain)[0] ?? []
      if (kind === undefined) return null
      const tag = { result: 'stageResult', progress: 'stageProgress', folded: 'folded' }[kind]
      if (tag === undefined) throw new Error(`the replay cannot return ${kind} for ${event.event}`)
      return asSdk(value, tag)
    }
    landed(_moves: unknown, { fits }: { fits?: (landing: StageTypes.Landing) => boolean } = {}): unknown {
      return play((event) => {
        if (!event.startsWith('fits ')) return false
        const [value, answer] = event.slice('fits '.length).split(' -> ')
        if (fits!(landing(parsed(value!))) !== (answer === 'true')) throw new Error('fits gave another answer')
        return true
      })
    }
    expire = many(result)
    abandon = (): unknown => {
      const value = play()
      return value === null ? null : result(value)
    }
    running = many(running)
    holding = many(running)
    takeLines = (): unknown => play()
    reaction = (): unknown => play()
    takeReaction = (): unknown => play()
    visitorSpoke(): void {}
    beginTurn(): void {}
    endTurn = many((value) => ({ ...value, move: move(value['move']) }))
    nextDeadlineMs(): number | null {
      state = play() as Plain
      const due = state['next_deadline_ms'] as number | null
      return due === null ? null : due + 1_000_000
    }
    get busy(): unknown { return state['busy'] }
    get queued(): unknown { return state['queued'] }
    get linesWaiting(): unknown { return state['lines_waiting'] }
    get hello(): unknown { return state['hello'] }
    timeoutMs(name: string): unknown { return (state['timeouts_ms'] as Plain)[name] }
    moveOf(): unknown {
      const id = play()
      return id === null ? undefined : move(id)
    }
    shown = (): unknown => play()
    get mirror(): unknown {
      const value = play() as Plain
      const text = value['value'] as string | null
      return {
        slices: value['slices'],
        version: () => value['version'],
        value: () => (text === null ? undefined : parsed(text)),
        read: () => value['read'],
      }
    }
    async watch(onExpired: (r: StageTypes.StageResult) => void, { sleep }: { sleep: (ms: number) => Promise<void> }): Promise<void> {
      begin()
      for (let event = peek(); event !== null; event = peek()) {
        entries.shift()
        if (event.startsWith('sleep ')) await sleep(Number(event.slice('sleep '.length)))
        else if (event.startsWith('expired ')) onExpired(result(parsed(event.slice('expired '.length))) as never)
        else call(event)
      }
      await sleep(0)
    }
  }

  class ReplayMove {
    constructor(given: Plain) {
      Object.assign(this, given)
    }
  }
  const noMoves = { moveSet: () => [] }
  return {
    source: 'a replay',
    Stage: ReplayStage,
    Move: ReplayMove,
    MoveSet: class { constructor(moves: Iterable<unknown>) { return [...moves] } },
    Mirror: class {},
    loadSpec: () => noMoves,
    StagePageEvents: {
      parse: () => {
        begin()
        const name = peek()!.slice('parsed '.length)
        entries.shift()
        sink?.('ERROR', 'a line of the parser, which is not the Stage')
        return name === 'none' ? null : { event: name, payload: {} }
      },
    },
    landedAsk: () => play(),
    matchLabel: () => play(),
    SpeechStart,
    SpeechChunk,
    SpeechEnd,
    capture: (to: typeof sink) => void (sink = to),
  } as unknown as StageSdk
}

