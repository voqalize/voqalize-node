/** An interruption at every point of a turn: what is left in the conversation, on the wire and in the log. */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Finalize, SpeechStart, type Session, type Speech } from '../../src/index.ts'
import { setLogSink } from '../../src/internal/logger.ts'
import { FinalizeFrame, InterruptionFrame, UserMessageFrame } from '../../src/wire/frames.ts'
import { FakeClock } from '../../parity/runners/fake/clock.ts'
import { tool, type ModelChunk, type Tool } from '../../src/voice/index.ts'
import { started as startCall, rest } from '../support/adapter.ts'
import { captureLogs } from '../support/session.ts'
import {
  ask, askInTurn, call, calls, chunk, Coach, done, gate, history, quietSession, say, settled, shape, shown, startTurn, steppedSession,
  text, think, type OnAbort, type Step,
} from '../support/voice-model.ts'

let logs: ReturnType<typeof captureLogs>
beforeEach(() => { logs = captureLogs() })
afterEach(() => logs.stop())
const at = (level: string): string[] => logs.lines.filter((line) => line.level === level).map((line) => line.message)
const never = new Promise<never>(() => {})
const HELLO = 'user: hello'

// Each script stops for ever at the point where the caller interrupts.
const POINTS: [string, Step[][], string[], string[]][] = [
  ['before the first chunk', [[never]], [], [HELLO]],
  ['after an empty chunk', [[chunk(), never]], [], [HELLO]],
  ['on a thought', [[chunk(think('hm')), never]], [], [HELLO]],
  ['on a part of another kind', [[chunk({ type: 'other' }), never]], [], [HELLO]],
  ['on speech', [[chunk(say('One ')), never]], ['[', 'One '], [HELLO, 'model: One ']],
  ['on an opening that is held', [[chunk(say('Default')), never]], [], [HELLO]],
  ['on a held end', [[chunk(say('Say default')), never]], ['[', 'Say '], [HELLO, 'model: Say default']],
  ['on a call written as text', [[chunk(say('default_api:x')), never]], [], [HELLO]],
  ['on one after speech', [[chunk(say('Say default_api:x')), never]], ['[', 'Say ', ']'], [HELLO, 'model: Say ']],
  ['during a tool', [[chunk(say('One '), call('ping'), call('slow'))]], ['[', 'One '], [HELLO, 'model: One |call:ping', 'results: result:ping']],
  ['during the only tool', [[chunk(call('slow'))]], [], [HELLO]],
  ['during a tool after a thought', [[chunk(think('hm'), call('slow'))]], [], [HELLO]],
  ['after a result', [[chunk(call('ping')), never]], [], [HELLO, 'model: call:ping', 'results: result:ping']],
  ['after the answer, before the stream ends', [[chunk(say('One ')), done(), never]], ['[', 'One ', ']'], [HELLO, 'model: One ']],
  ['before the follow-up speaks', [calls('lookup'), [never]], [], [HELLO, 'model: call:lookup', 'results: result:lookup']],
  ['during the follow-up', [calls('lookup'), [chunk(say('It ')), never]], ['[', 'It '], [HELLO, 'model: call:lookup', 'results: result:lookup', 'model: It ']],
  ['during the second attempt', [text('default_api:x'), [never]], [], [HELLO]],
]

describe.each<OnAbort>(['throws', 'ends', 'ignores'])('a library that %s when it is aborted', (onAbort) => {
  test.each(POINTS)('cut %s', async (_, script, spoken, left) => {
    const steps: { kind: string; turnId: number }[] = []
    const brain = new Coach([...script, text('never')])
    brain.client.onAbort = onAbort
    brain.gate = never
    const turn = askInTurn(brain, 'hello', steppedSession(steps))
    await settled()
    turn.cut()
    // In the instant of the cut, before anything else has a chance to run.
    expect(history(brain)).toEqual(left)
    expect(at('INFO')).toHaveLength(1)
    expect(steps.filter((step) => step.kind === 'model')).toHaveLength(script.length)
    expect(steps.every((step) => step.turnId === 2)).toBe(true)
    expect(brain.client.signals.every((signal) => signal.aborted)).toBe(true)
    await turn.finished
    await settled()
    expect([history(brain), turn.spoken(), turn.how]).toEqual([left, spoken, 'cut'])
    expect(brain.client.requests).toHaveLength(script.length)
    expect(at('INFO')).toHaveLength(1)
    expect([...at('ERROR'), ...at('WARNING').filter((line) => line.startsWith('tool'))]).toEqual([])
  })
})

test('a tool that finishes after the cut files nothing, whatever it does', async () => {
  for (const finish of ['resolve', 'reject'] as const) {
    const brain = new Coach([calls('ping', 'slow')])
    const { promise, resolve, reject } = Promise.withResolvers<void>()
    brain.gate = promise
    const turn = askInTurn(brain)
    await settled()
    turn.cut()
    if (finish === 'resolve') resolve()
    else reject(new Error('late'))
    await turn.finished
    await settled()
    expect(history(brain)).toEqual([HELLO, 'model: call:ping', 'results: result:ping'])
  }
  expect(at('WARNING')).toEqual([])
})

test('a tool that finishes in the same instant as the cut files nothing', async () => {
  const brain = new Coach([calls('slow'), text('no')])
  const { promise, resolve } = gate()
  brain.gate = promise
  const turn = askInTurn(brain)
  await settled()
  resolve()
  turn.cut()
  await turn.finished
  expect(history(brain)).toEqual([HELLO])
})

test.each<[string, Partial<AsyncIterator<ModelChunk>>]>([
  ['cannot be closed', {}],
  ['throws when it is closed', { return: () => { throw new Error('closing') } }],
  ['rejects when it is closed', { return: () => Promise.reject(new Error('closing')) }],
  ['never closes', { return: () => never }],
])('a stream that %s holds nothing up', async (_, closing) => {
  const strays: unknown[] = []
  const stray = (error: unknown): void => void strays.push(error)
  process.on('unhandledRejection', stray)
  const brain = new Coach([])
  const answers = [chunk(say('One '))]
  brain.client.stream = () => ({
    [Symbol.asyncIterator]: () => ({ next: () => { const value = answers.shift(); return value ? Promise.resolve({ done: false, value }) : never }, ...closing }),
  }) as unknown as AsyncGenerator<ModelChunk>
  const turn = askInTurn(brain)
  await settled()
  turn.cut()
  await turn.finished
  await settled()
  process.off('unhandledRejection', stray)
  expect([turn.how, history(brain), strays]).toEqual(['cut', [HELLO, 'model: One '], []])
})

test('a tool gets the signal of the turn, and the model the one of its request', async () => {
  let given: AbortSignal | undefined
  class Watching extends Coach {
    override lookup = tool({ name: 'lookup', description: '', needsResultNow: true, run: (_, { signal }) => { given = signal } })
  }
  const brain = new Watching([calls('lookup'), [never]])
  const turn = askInTurn(brain)
  await settled()
  expect([given!.aborted, ...brain.client.signals.map((signal) => signal.aborted)]).toEqual([false, true, false])
  turn.cut()
  expect([given!.aborted, brain.client.signals[1]!.aborted]).toEqual([true, true])
  const alone = new Watching([calls('lookup')])
  await ask(alone)
  expect(given!.aborted).toBe(true)
})

describe('the next turn', () => {
  test('starts from a conversation in order while a respond of the customer holds the old one up', async () => {
    const held = gate()
    class Slow extends Coach {
      override async *respond(session: Session): AsyncGenerator<Speech, void, void> {
        for await (const speech of super.respond(session)) {
          yield speech
          if (speech.type === 'speechChunk' && this.client.requests.length === 1) await held.promise
        }
      }
    }
    const brain = new Slow([[chunk(call('ping'), say('One ')), chunk(say('default'))], text('Two.')])
    const first = askInTurn(brain)
    await settled()
    first.cut()
    const second = askInTurn(brain, 'and?', quietSession, 3)
    await second.finished
    expect(shown(brain.client.requests[1]!)).toEqual([HELLO, 'model: call:ping|One ', 'results: result:ping', 'user: and?'])
    held.resolve()
    await first.finished
    expect(first.spoken()).toEqual(['[', 'One '])
    expect(history(brain)).toEqual([HELLO, 'model: call:ping|One ', 'results: result:ping', 'user: and?', 'model: Two.'])
    expect(at('INFO')).toHaveLength(2)
  })

  test('may be cut as well, twice in a row', async () => {
    const brain = new Coach([[chunk(call('slow'))], [chunk(call('slow'))], text('Three.')])
    brain.gate = never
    const turns = []
    for (const id of [2, 3]) {
      const turn = askInTurn(brain, `m${id}`, quietSession, id)
      await settled()
      turn.cut()
      turn.cut()
      turns.push(turn.finished)
    }
    await ask(brain, 'last')
    await Promise.all(turns)
    expect(history(brain)).toEqual(['user: m2', 'user: m3', 'user: last', 'model: Three.'])
    expect(at('INFO')).toHaveLength(3)
  })

  test('gets its own finalize, and the cut one what was heard of it, through the adapter', async () => {
    const brain = new Coach([[chunk(say('One '), say('two ')), never], text('Three four.')])
    const { adapter } = await startCall(brain)
    await adapter.handleFrame(new UserMessageFrame({ turnId: 2n, text: 'a', language: '' }))
    await rest()
    for (const frame of [
      new InterruptionFrame({ throughTurn: 2n }), new UserMessageFrame({ turnId: 3n, text: 'b', language: '' }),
      new FinalizeFrame({ speechId: 1n, heardText: 'One' }),
    ]) await adapter.handleFrame(frame)
    await rest()
    await adapter.handleFrame(new FinalizeFrame({ speechId: 2n, heardText: 'Three' }))
    expect(history(brain)).toEqual(['user: a', 'model: One', 'user: b', 'model: Three'])
  })
})

describe('a start of speech that was cut before anyone took it', () => {
  test.each(['respond', 'sayLine'] as const)('%s waits for no finalize', async (which) => {
    const brain = new Coach([text('One.')])
    let error: unknown = 'none'
    const turn = startTurn(async function* () {
      const inner = which === 'respond' ? brain.respond(quietSession) : brain.sayLine('One.', { remember: true })
      expect((await inner.next()).value).toBeInstanceOf(SpeechStart)
      await settled()
      // Code of the customer that does not look whether its turn was cut.
      error = await inner.next().catch((why: unknown) => why)
      yield* []
    })
    await settled(1)
    turn.cut()
    await turn.finished
    expect(error).toMatchObject({ name: 'AbortError' })
    brain.onFinalize(quietSession, new Finalize({ speechId: 1, heard: 'Welcome', generated: 'Welcome' }))
    expect(history(brain).at(-1)).toBe('model: Welcome')
  })

  test('respond does not begin in a turn that is over', async () => {
    const brain = new Coach([text('One.')])
    const turn = startTurn(async function* () {
      await settled()
      yield* brain.respond(quietSession)
    })
    turn.cut()
    await turn.finished
    expect([brain.toolsRead, brain.client.requests]).toEqual([0, []])
  })
})

test('a piece of speech that was cut is the last one, also for code that does not look', async () => {
  const brain = new Coach([[chunk(say('One '), say('two ')), done()]])
  const read: unknown[] = []
  const turn = startTurn(async function* () {
    const inner = brain.respond(quietSession)
    read.push(...[await inner.next(), await inner.next()].map(({ value }) => (value as Speech).type))
    await settled()
    read.push(await inner.next().then(({ value }) => value, (error: Error) => error.name))
    yield* []
  })
  await settled(1)
  turn.cut()
  await turn.finished
  expect(read).toEqual(['speechStart', 'speechChunk', 'AbortError'])
})

test('a tool that ends after the cut is not in the log, not even as slow', async () => {
  const clock = new FakeClock()
  for (const fails of [true, false]) {
    const brain = new Coach([calls('slow')], { clock })
    const { promise, resolve, reject } = Promise.withResolvers<void>()
    brain.gate = promise
    const turn = askInTurn(brain)
    await settled()
    clock.moveTo(clock.now() + 500)
    if (fails) reject(new Error('late'))
    else resolve()
    turn.cut()
    await turn.finished
  }
  expect(at('WARNING')).toEqual([])
})

describe('code of the customer that runs inside the cut', () => {
  const cutWith = async (listen: (signal: AbortSignal, brain: Coach) => void, order: string[] = []) => {
    class Listening extends Coach {
      override slow: Tool = tool({ name: 'slow', description: '', run: (_, { signal }): unknown => (listen(signal, this), never) })
    }
    const brain = new Listening([[chunk(say('One '), call('ping'), call('slow'))]])
    const session = { ...quietSession, canReportSteps: true, reportStep: (step: { kind: string }) => void order.push(`${step.kind} step`) }
    const turn = askInTurn(brain, 'hello', session as never)
    await settled()
    order.length = 0
    turn.cut()
    await turn.finished
    return { brain, turn }
  }
  const LEFT = [HELLO, 'model: One |call:ping', 'results: result:ping']

  test('a listener of a tool that throws or rejects is logged and breaks nothing', async () => {
    for (const fail of [() => { throw new Error('listener') }, () => Promise.reject(new Error('listener'))]) {
      const { brain, turn } = await cutWith((signal) => signal.addEventListener('abort', fail))
      expect([history(brain), turn.how]).toEqual([LEFT, 'cut'])
    }
    await settled()
    expect(at('ERROR')).toEqual(Array(2).fill('brain: a listener of turn.signal failed'))
    expect(at('INFO')).toHaveLength(2)
  })

  test('it runs after the cleanup, and what it adds comes after what is left', async () => {
    const order: string[] = []
    const { brain } = await cutWith((signal, coach) => signal.addEventListener('abort', () => {
      order.push(`listener: ${history(coach).length}`)
      coach.appendNote('(cut)')
    }), order)
    expect(order).toEqual(['model step', 'listener: 3'])
    expect(history(brain)).toEqual([...LEFT, 'user: (cut)'])
  })

  test('a listener on the request of the model that throws changes nothing', async () => {
    const brain = new Coach([[chunk(say('One ')), never]])
    const { stream } = brain.client
    brain.client.stream = function (contents, choice, signal) {
      signal.addEventListener('abort', () => { throw new Error('library') })
      return stream.call(this, contents, choice, signal)
    }
    const turn = askInTurn(brain)
    await settled()
    turn.cut()
    await turn.finished
    expect(history(brain)).toEqual([HELLO, 'model: One '])
    expect(at('INFO')).toHaveLength(1)
  })

  test('a log sink that throws changes nothing', async () => {
    let written = 0
    setLogSink(() => {
      written++
      throw new Error('disk full')
    })
    const { brain, turn } = await cutWith(() => {})
    expect([history(brain), turn.how]).toEqual([LEFT, 'cut'])
    expect(written).toBeGreaterThan(0)
  })

  test('a step that cannot be sent and a connection that fails do not stop the rest', async () => {
    class Broken extends Coach {
      broken = false
      protected override setTurnParts(...args: Parameters<Coach['setTurnParts']>): void {
        if (this.broken) throw new Error('parts')
        super.setTurnParts(...args)
      }
    }
    const brain = new Broken([[chunk(call('slow'))]])
    brain.gate = never
    const session = { ...quietSession, canReportSteps: true, reportStep: () => { throw new Error('step') } }
    const turn = askInTurn(brain, 'hello', session)
    await settled()
    brain.broken = true
    turn.cut()
    await turn.finished
    expect(turn.how).toBe('cut')
    expect(at('INFO')).toHaveLength(1)
    expect(brain.client.signals[0]!.aborted).toBe(true)
  })
})

describe('the cleanup runs once', () => {
  const SCRIPT = (): Step[][] => [[chunk(say('One ')), chunk(call('lookup'))], text('Two.')]
  /** Lets `ticks` promises go on. */
  const pass = async (ticks: number): Promise<void> => {
    for (let i = 0; i < ticks; i++) await null
  }

  test('wherever in the turn the cut comes, also while it ends by itself', async () => {
    const hows = new Set<string>()
    for (let ticks = 0; ticks < 220; ticks++) {
      const steps: { kind: string }[] = []
      const brain = new Coach(SCRIPT())
      const turn = askInTurn(brain, 'hello', steppedSession(steps))
      await pass(ticks)
      const lines = at('INFO').length
      const spoken = turn.spoken()
      turn.cut()
      const left = history(brain)
      await turn.finished
      await settled()
      expect(turn.spoken()).toEqual(spoken)
      expect(history(brain)).toEqual(left)
      expect(at('INFO').length - lines).toBeLessThanOrEqual(1)
      expect(at('INFO')).toHaveLength(ticks + 1)
      expect(steps.filter((step) => step.kind === 'model')).toHaveLength(brain.client.requests.length)
      expect(left.join('\n').split('call:').length).toBe(left.join('\n').split('result:').length)
      hows.add(turn.how)
    }
    // Late enough that the last ones had ended.
    expect([...hows]).toEqual(['cut', 'done'])
  })

  test('when return() and the abort come together, in either order', async () => {
    for (const abortFirst of [true, false]) {
      const brain = new Coach(SCRIPT())
      const inner = { speech: null as AsyncGenerator<Speech, void, void> | null }
      const turn = startTurn(() => (inner.speech = brain.onUserMessage(quietSession, { text: 'hello', language: '' }, null as never)))
      await pass(20)
      if (abortFirst) turn.cut()
      const returned = inner.speech!.return()
      if (!abortFirst) turn.cut()
      await returned
      await turn.finished
      await settled()
    }
    expect(at('INFO')).toHaveLength(2)
  })

  test('and a respond that nobody closed is cleaned up when its turn ends', async () => {
    const brain = new Coach([[chunk(say('One ')), chunk(call('slow'))]])
    const turn = startTurn(async function* () {
      const speech = brain.respond(quietSession)
      yield* shape([(await speech.next()).value as Speech]) as never[]
    })
    await turn.finished.catch(() => {})
    expect(at('INFO')).toHaveLength(1)
    expect(brain.client.signals[0]!.aborted).toBe(true)
  })
})

test('a brain takes the turn that another copy of the package runs', async () => {
  vi.resetModules()
  const other = await import('../support/voice-model.ts')
  expect(other.Coach).not.toBe(Coach)
  const brain = new other.Coach([[other.chunk(other.call('slow'))]])
  brain.gate = never
  brain.show = tool({ name: 'show', description: '', run: () => 1 }) // of this copy
  const turn = askInTurn(brain as unknown as Coach)
  await settled()
  turn.cut()
  await turn.finished
  expect(other.history(brain)).toEqual([HELLO])
})
