/**
 * Port of `unit/test_voice_core.py`, on a scripted model of our own instead of Gemini, and of what
 * `unit/test_gemini_turn.py`, `unit/test_gemini_heard_truth.py` and `unit/test_gemini_leaked_call.py` say about
 * the core. The Gemini and OpenAI builders port those files for their own requests and types; that
 * `ToolChoice.only` becomes the model's own setting is theirs too.
 */
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { Finalize, type Session } from '../../src/index.ts'
import { historyOf } from '../../src/voice/internals.ts'
import { ModelUsage, RETRY_TEXT, tool, ToolChoice } from '../../src/voice/index.ts'
import { FakeClock } from '../../parity/runners/fake/clock.ts'
import { captureLogs } from '../support/session.ts'
import {
  ask, call, calls, chunk, Coach, done, drain, history, quietSession, say, ScriptedBrain, shown, steppedSession, text, think,
} from '../support/voice-model.ts'

let logs: ReturnType<typeof captureLogs>
beforeEach(() => { logs = captureLogs() })
afterEach(() => logs.stop())
const at = (level: string): string[] => logs.lines.filter((line) => line.level === level).map((line) => line.message)
const finalize = (brain: ScriptedBrain, heard: string): void =>
  void brain.onFinalize(quietSession, new Finalize({ speechId: 1, heard, generated: `${heard} and more` }))

describe('unit/test_voice_core.py', () => {
  test('a note is a message from the user and starts nothing', () => {
    const brain = new Coach([])
    brain.appendNote('(They opened pricing.)')
    expect(history(brain)).toEqual(['user: (They opened pricing.)'])
    expect(brain.client.requests).toEqual([])
  })

  test('a line of its own takes its own finalize and stays out of the conversation', async () => {
    const brain = new Coach([text('From the model.')])
    expect(await drain(brain.sayLine('One moment.'))).toEqual(['[', 'One moment.', ']'])
    expect(history(brain)).toEqual([])
    await ask(brain)
    finalize(brain, 'One moment.')
    finalize(brain, 'From the')
    expect(history(brain)).toEqual(['user: hello', 'model: From the'])
  })

  test('a remembered line is cut to what was heard', async () => {
    const brain = new Coach([])
    await drain(brain.sayLine('Which city are you in?', { remember: true }))
    expect(history(brain)).toEqual(['model: Which city are you in?'])
    finalize(brain, 'Which city')
    expect(history(brain)).toEqual(['model: Which city'])
  })

  test('respondWith NONE takes the tools away', async () => {
    const brain = new Coach([[chunk(call('ping'), say('Here it is.')), done()]])
    brain.appendNote('hello')
    expect(await drain(brain.respondWith(quietSession, { tools: ToolChoice.NONE }))).toEqual(['[', 'Here it is.', ']'])
    expect(brain.client.choices).toEqual(['none'])
  })

  test('respondWith only asks for that tool, and does not go through an override of respond', async () => {
    let responded = 0
    class Mine extends Coach {
      override respond(session: Session) { return (responded++, super.respond(session)) }
    }
    const brain = new Mine([calls('ping')])
    await drain(brain.respondWith(quietSession, { tools: ToolChoice.only('ping') }))
    expect([brain.client.choices, brain.ran, responded]).toEqual([['only ping'], ['ping'], 0])
  })
})

describe('the turn', () => {
  test('a thought is kept and not spoken', async () => {
    const brain = new Coach([[chunk(think('weighing it up')), ...text('Good evening.')]])
    expect(await ask(brain)).toEqual(['[', 'Good evening.', ']'])
    expect(history(brain)).toEqual(['user: hello', 'model: (weighing it up)|Good evening.'])
  })

  test('a stream that ends without saying so still closes the speech', async () => {
    const brain = new Coach([[chunk(say('Cut short'))]])
    expect(await ask(brain)).toEqual(['[', 'Cut short', ']'])
    expect(brain.client.requests).toHaveLength(1)
  })

  test('a turn that only acts ends after one request, and the result goes with the next message', async () => {
    const brain = new Coach([calls('ping'), text('It was pong.')])
    expect(await ask(brain)).toEqual([])
    expect(history(brain)).toEqual(['user: hello', 'model: call:ping', 'results: result:ping'])
    await ask(brain, 'and?')
    expect(shown(brain.client.requests[1]!)).toEqual(['user: hello', 'model: call:ping', 'results: result:ping', 'user: and?'])
  })

  test('one call that needs its result now asks again with every result', async () => {
    const brain = new Coach([calls('ping', 'lookup'), text("It's 42.")])
    expect(await ask(brain)).toEqual(['[', "It's 42.", ']'])
    expect(brain.client.requests).toHaveLength(2)
    expect(history(brain)).toEqual(['user: hello', 'model: call:ping|call:lookup', 'results: result:ping|result:lookup', "model: It's 42."])
    expect(brain.toolsRead).toBe(1)
  })

  test.each([[2, ['auto', 'auto', 'none']], [0, ['none']]])('maxToolHops %i stops a chain of calls', async (maxToolHops, choices) => {
    const brain = new Coach(choices.map(() => [chunk(call('lookup'), say('ok ')), done()]), { maxToolHops })
    await ask(brain)
    expect(brain.client.choices).toEqual(choices)
    expect(brain.ran).toHaveLength(maxToolHops)
    expect(at('WARNING').filter((line) => line.includes(`max_tool_hops=${maxToolHops};`))).toHaveLength(1)
  })

  test('maxToolHops is six by default', async () => {
    const brain = new Coach(Array.from({ length: 9 }, () => calls('lookup')))
    await ask(brain)
    expect(brain.client.choices).toEqual([...Array<string>(6).fill('auto'), 'none'])
  })

  test.each([[-1, '-1'], [1.5, '1.5'], [NaN, 'NaN'], [Infinity, 'Infinity'], ['3', 'a string'], [null, 'null']])(
    'maxToolHops %j is refused: in Python there is then no limit (approved difference D1)', (maxToolHops, shown) => {
      expect(() => new Coach([], { maxToolHops: maxToolHops as number })).toThrow(
        new RangeError(`maxToolHops must be a whole number, 0 or more, not ${shown}`),
      )
    })

  test('speech before a call goes out before the tool runs, also from the same chunk', async () => {
    for (const steps of [[chunk(say('Opening it now.')), chunk(call('ping')), done()], [chunk(say('Opening it now.'), call('ping')), done()]]) {
      const brain = new Coach([steps])
      const seen: string[] = []
      for await (const speech of brain.onUserMessage(quietSession, { text: 'hello', language: '' }, null as never)) {
        seen.push(`${speech.type} ${brain.ran.length}`)
      }
      expect(seen).toEqual(['speechStart 0', 'speechChunk 0', 'speechEnd 1'])
      expect(history(brain)).toEqual(['user: hello', 'model: Opening it now.|call:ping', 'results: result:ping'])
    }
  })

  test('calls run one after another, in their order', async () => {
    const order: string[] = []
    const slow = (name: string) => tool({
      name, description: '', run: async () => {
        order.push(`${name} begins`)
        await new Promise(setImmediate)
        order.push(`${name} ends`)
      },
    })
    class Two extends Coach { override get tools() { return [slow('b'), slow('a')] } }
    await ask(new Two([[chunk(call('b'), call('a')), done()]]))
    expect(order).toEqual(['b begins', 'b ends', 'a begins', 'a ends'])
  })

  test('a note made inside a tool comes after the result, never between it and its call', async () => {
    class Moving extends Coach {
      override ping = tool({ name: 'ping', description: '', run: () => this.appendNote('now on the meals tab') })
    }
    const brain = new Moving([calls('ping', 'show')])
    await ask(brain)
    expect(history(brain)).toEqual([
      'user: hello', 'model: call:ping|call:show', 'results: result:ping|result:show', 'user: now on the meals tab',
    ])
  })

  test('the model gets the array as it was, whatever changes in the middle of the turn', async () => {
    const brain: Coach = new Coach([[() => brain.appendNote('later'), ...text('Hi.')]])
    let seen: readonly unknown[] = []
    const { stream } = brain.client
    brain.client.stream = function (contents, ...rest) { return (seen = contents, stream.call(this, contents, ...rest)) }
    await ask(brain)
    expect(seen).toHaveLength(1)
    expect(history(brain)).toHaveLength(3)
  })

  test('an error of the model ends the turn with it, after the cleanup', async () => {
    const brain = new Coach([[chunk(say('One ')), new Error('stream broke')]])
    await expect(ask(brain)).rejects.toThrow('stream broke')
    expect(history(brain)).toEqual(['user: hello', 'model: One '])
    expect(at('INFO')).toHaveLength(1)
    expect(brain.client.signals[0]!.aborted).toBe(true)
  })

  test('every request is aborted and closed when nobody reads it any more, also without a turn', async () => {
    const brain = new Coach([calls('lookup'), text('a', 'b')])
    const speech = brain.onUserMessage(quietSession, { text: 'hello', language: '' }, null as never)
    for await (const each of speech) if (each.type === 'speechChunk') break
    expect(brain.client.signals.map((signal) => signal.aborted)).toEqual([true, true])
    expect(brain.client.closed).toBe(2)
    expect(at('INFO')).toHaveLength(1)
  })
})

describe('a call written as text', () => {
  test('is not spoken, leaves the conversation, and is asked for once more with a note', async () => {
    const brain = new Coach([text('default_api:', 'ping'), calls('ping')])
    expect(await ask(brain)).toEqual([])
    expect(brain.ran).toEqual(['ping'])
    expect(shown(brain.client.requests[1]!)).toEqual(['user: hello', `user: ${RETRY_TEXT}`])
    expect(history(brain)).toEqual(['user: hello', 'model: call:ping', 'results: result:ping'])
  })

  test('twice ends the turn', async () => {
    const brain = new Coach([text('default_api:ping'), text('default_api:ping'), text('never')])
    expect(await ask(brain)).toEqual([])
    expect(brain.client.requests).toHaveLength(2)
    expect(history(brain)).toEqual(['user: hello'])
    expect(at('WARNING')).toEqual([
      'turn: model=a-model wrote a function call as text or malformed; none of the call was spoken and nothing ran — asking once more',
      'turn: model=a-model wrote a function call as text or malformed again; the turn ends without it',
    ])
  })

  test('the note goes with one request only', async () => {
    const brain = new Coach([[done({ malformed: true })], calls('lookup'), text('ok')])
    await ask(brain)
    expect(brain.client.requests.map((sent) => shown(sent).filter((m) => m.includes(RETRY_TEXT)).length)).toEqual([0, 1, 0])
  })

  test('after speech is cut where it begins, and the speech ends there', async () => {
    const seen: number[] = []
    const brain = new Coach([
      [chunk(think('hm')), chunk(say('Opening it. ')), chunk(say('certain_tool_call')), () => seen.push(1), chunk(say(' ping')), done()],
      calls('ping'),
    ])
    const out: string[] = []
    for await (const s of brain.onUserMessage(quietSession, { text: 'hello', language: '' }, null as never)) out.push(`${s.type} ${seen.length}`)
    expect(out).toEqual(['speechStart 0', 'speechChunk 0', 'speechEnd 0'])
    expect(at('WARNING')[0]).toBe(
      'turn: model=a-model wrote a function call as text after speech began; the words before it were spoken and none of the call was',
    )
    expect(history(brain)).toEqual(['user: hello', 'model: (hm)|Opening it. ', 'model: call:ping', 'results: result:ping'])
  })

  test('is also found when the stream ends without saying so', async () => {
    const brain = new Coach([[chunk(say('default_api:ping'))], calls('ping')])
    expect(await ask(brain)).toEqual([])
    expect([brain.ran, brain.client.requests.length]).toEqual([['ping'], 2])
  })

  test('is not asked for again when the model also made a real call', async () => {
    const brain = new Coach([[chunk(say('Opening. ')), chunk(call('ping')), chunk(say('default_api:ping')), done()]])
    expect(await ask(brain)).toEqual(['[', 'Opening. ', ']'])
    expect(brain.client.requests).toHaveLength(1)
    expect(history(brain)).toEqual(['user: hello', 'model: Opening. |call:ping', 'results: result:ping'])
  })

  test('a real call stays when the text around it goes', async () => {
    const brain = new Coach([[chunk(think('hm'), say('{"name": "ping"}')), chunk(call('ping')), done()]])
    await ask(brain)
    expect(history(brain)).toEqual(['user: hello', 'model: call:ping', 'results: result:ping'])
  })

  test('an opening that was held to the end is spoken, unless the answer ended malformed', async () => {
    expect(await ask(new Coach([text('Default')]))).toEqual(['[', 'Default', ']'])
    expect(await ask(new Coach([[chunk(say('Default'))]]))).toEqual(['[', 'Default', ']'])
    expect(await ask(new Coach([[chunk(say('Default')), done({ malformed: true })], text('Hi.')]))).toEqual(['[', 'Hi.', ']'])
  })
})

describe('what the caller heard', () => {
  test('finalizes are for the units that spoke, first in, first out; one too many is the greeting', async () => {
    const brain = new Coach([[chunk(say('One moment. ')), ...calls('lookup')], calls('lookup'), text('It is 42.')])
    finalize(brain, 'Welcome')
    finalize(brain, '')
    await ask(brain)
    finalize(brain, 'One')
    finalize(brain, 'It is')
    expect(history(brain)).toEqual([
      'model: Welcome', 'user: hello', 'model: One|call:lookup', 'results: result:lookup',
      'model: call:lookup', 'results: result:lookup', 'model: It is',
    ])
  })

  test('a unit that nobody heard leaves the conversation', async () => {
    const brain = new Coach([text('One ', 'two')])
    await ask(brain)
    finalize(brain, '')
    expect(history(brain)).toEqual(['user: hello'])
  })

  test('issue 311: a thought keeps its own words', async () => {
    const brain = new Coach([[chunk(think('The user wants rooms.')), ...text('We have three ', 'rooms free.')]])
    await ask(brain)
    finalize(brain, 'We have three')
    expect(history(brain)).toEqual(['user: hello', 'model: (The user wants rooms.)|We have three'])
  })

  test('issue 312: a call after its unit left the conversation runs, files nothing and ends the turn', async () => {
    const steps: unknown[] = []
    const brain: Coach = new Coach([
      [chunk(say('Let me check. ')), () => finalize(brain, ''), chunk(call('lookup')), chunk(say('more')), done()], text('It is 42.'),
    ])
    expect(await ask(brain, 'hello', steppedSession(steps))).toEqual(['[', 'Let me check. '])
    expect([brain.ran, brain.client.requests.length, history(brain)]).toEqual([['lookup'], 1, ['user: hello']])
    expect(steps).toMatchObject([{ kind: 'model' }])
    expect(at('WARNING')).toEqual(['turn: model=a-model called lookup after its answer had left the conversation; the turn ends'])
    expect(await ask(brain, 'again')).toEqual(['[', 'It is 42.', ']'])
  })
})

describe('a tool', () => {
  class Odd extends Coach {
    readonly odd
    constructor(run: () => unknown, options?: { clock: FakeClock }) {
      super([calls('odd')], options)
      this.odd = tool({ name: 'odd', description: '', run })
    }
    override get tools() { return [this.odd] }
  }
  const answer = async (brain: Coach): Promise<unknown> => (await ask(brain), historyOf(brain).at(-1))

  test.each<[string, () => unknown, unknown]>([
    ['a value', () => 0, { result: 0 }],
    ['a promise', async () => [1], { result: [1] }],
    ['nothing', () => {}, { result: null }],
    ['a promise of nothing', async () => {}, { result: null }],
    ['an error, at once', () => { throw new Error('kaboom') }, { error: 'kaboom' }],
    ['an error, later', async () => { throw new TypeError('kaboom') }, { error: 'kaboom' }],
    ['an error without words', () => { throw new Error('') }, { error: '' }],
    ['something thrown that is no error', () => { throw 'kaboom' }, { error: 'kaboom' }],
    ['an abort of its own', () => { throw new DOMException('too slow', 'TimeoutError') }, { error: 'too slow' }],
  ])('may give %s', async (_, run, value) => {
    expect(await answer(new Odd(run))).toMatchObject({ role: 'results', parts: [{ value }] })
  })

  test('may give what JSON cannot hold: the adapter decides what the model reads', async () => {
    const value = { at: 1n, self: null as unknown }
    value.self = value
    expect(await answer(new Odd(() => value))).toMatchObject({ parts: [{ value: { result: { at: 1n } } }] })
  })

  test('that failed is a warning without its text, which is at DEBUG', async () => {
    await answer(new Odd(() => { throw new RangeError('no account 4711') }))
    expect(at('WARNING')).toEqual(['tool odd failed: RangeError. The reason is logged at DEBUG'])
    expect(at('DEBUG')).toEqual(['tool odd failed: no account 4711'])
    expect(logs.lines.filter((line) => line.level !== 'DEBUG' && line.error !== undefined)).toEqual([])
  })

  test('that does not exist is answered, in the words of Python', async () => {
    const brain = new Coach([[chunk(call("it's")), done()]])
    expect(await answer(brain)).toMatchObject({ parts: [{ value: { error: 'there is no tool named "it\'s"' } }] })
    expect(at('WARNING')).toEqual(['tool it\'s failed: there is no tool named "it\'s"'])
  })

  const slow = (ms: number) => `tool Odd.odd took ${ms}ms, over the 20ms budget; the user waited for it`
  test.each([[20, []], [20.5, [slow(20)]], [21.5, [slow(22)]]])('that takes %d ms', async (ms, warnings) => {
    const clock = new FakeClock()
    clock.moveTo(5000)
    await answer(new Odd(() => clock.moveTo(clock.now() + ms), { clock }))
    expect(at('WARNING')).toEqual(warnings)
  })
})

describe('the line in the log', () => {
  test('says what the turn did and cost, and never what was said', async () => {
    const clock = new FakeClock()
    clock.moveTo(5000)
    const pass = (ms: number) => () => clock.moveTo(clock.now() + ms)
    const brain = new Coach([
      [pass(10.5), chunk(call('lookup')), pass(1), done({ usage: new ModelUsage({ input: 100, output: 5 }) })],
      [pass(20), chunk(say('Pong.')), pass(8.5), done({ usage: new ModelUsage({ input: 150, cachedInput: 40, output: 4, reasoning: 2 }) })],
    ], { clock })
    await ask(brain)
    expect(at('INFO')).toEqual([
      'turn: model=a-model hops=2 calls=1 awaited=1 speechless=no open=10ms speak=32ms total=40ms prompt=250 cached=40 output=9 thoughts=2',
    ])
    expect(logs.lines.map((line) => line.message).join()).not.toMatch(/hello|Pong/)
  })

  test('a moment that never came is none, and counts that nobody reported are left out', async () => {
    await ask(new Coach([[]]))
    await ask(new Coach([calls('ping')]))
    expect(at('INFO')).toEqual([
      'turn: model=a-model hops=1 calls=0 awaited=0 speechless=yes open=none speak=none total=0ms — no usage reported',
      'turn: model=a-model hops=1 calls=1 awaited=0 speechless=yes open=0ms speak=none total=0ms — no usage reported',
    ])
  })
})
