/**
 * Port of `unit/test_gemini_turn.py`: `GeminiBrain` speaks first, and a result waits. The core's own tests are in
 * `voice-core.test.ts`; here the parts, the requests and the counts are Gemini's.
 *
 * Not ported, since there is nothing like it here: that google-genai's own conversion can call the declared method,
 * and that the wrapper leaves the method's docstring, signature and annotations alone (a tool is an object here,
 * not a method); and the mark as an attribute of a function (`needsResultNow` is an option).
 */
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { z } from 'zod'
import { tool } from '../../src/gemini/index.ts'
import { defineAction } from '../../src/index.ts'
import { errorText } from '../../src/internal/logger.ts'
import { UserMessageFrame } from '../../src/wire/frames.ts'
import { FakeClock } from '../../parity/runners/fake/clock.ts'
import { ofKind, rest, started } from '../support/adapter.ts'
import { ask, askInTurn, call, calls, chunk, contents, done, GeminiCoach, history, text, type Chunk } from '../support/gemini-model.ts'
import { gate, quietSession, settled, steppedSession } from '../support/voice-model.ts'
import { captureLogs } from '../support/session.ts'

let logs: ReturnType<typeof captureLogs>
beforeEach(() => { logs = captureLogs() })
afterEach(() => logs.stop())
const at = (level: string): string[] => logs.lines.filter((line) => line.level === level).map(({ message }) => message)
const turnLine = (): string => at('INFO').find((line) => line.startsWith('turn:'))!
const response = (brain: GeminiCoach) => contents(brain).at(-1)!.parts!.at(-1)!.functionResponse!
const user = (words: string) => ({ role: 'user', parts: [{ text: words }] })

describe('the two rules', () => {
  test('a thought is not spoken', async () => {
    const brain = new GeminiCoach([[chunk([{ text: 'weighing it up', thought: true }]), ...text('Good evening.')]])
    expect(await ask(brain)).toEqual(['[', 'Good evening.', ']'])
    expect(history(brain)[1]).toContain('weighing it up')
  })

  test('a stream that ends without a finish reason still closes the unit', async () => {
    expect(await ask(new GeminiCoach([[chunk([{ text: 'Cut short' }])]]))).toEqual(['[', 'Cut short', ']'])
  })
})

test('an answer goes on after a finish reason of null', async () => {
  const going = { candidates: [{ content: { parts: [{ text: 'One ' }] }, finishReason: null }] } as unknown as Chunk
  expect(await ask(new GeminiCoach([[going, ...text('two')]]))).toEqual(['[', 'One ', 'two', ']'])
})

describe('the loop', () => {
  test('a turn that only acks ends after one request', async () => {
    const brain = new GeminiCoach([calls('ping'), text('never asked for')])
    await ask(brain)
    expect(brain.ran).toEqual(['ping'])
    expect(brain.scripted.requests).toHaveLength(1)
    expect(history(brain)).toEqual(['user: hello', 'model: call:ping', 'user: resp:ping'])
  })

  test('a result that waited reaches the model with the next message', async () => {
    const brain = new GeminiCoach([calls('ping'), text('It was pong.')])
    await ask(brain)
    await ask(brain)
    const second = brain.scripted.requests[1]!
    expect(second.map(({ role }) => role)).toEqual(['user', 'model', 'user', 'user'])
    expect(second[2]).toEqual({ role: 'user', parts: [{ functionResponse: { name: 'ping', response: { result: 'pong' } } }] })
    expect(history(brain).at(-1)).toBe('model: It was pong.')
  })

  test('a call that needs its result now asks again with every result', async () => {
    const brain = new GeminiCoach([calls('ping', 'lookup'), text("It's 42.")])
    expect(await ask(brain)).toEqual(['[', "It's 42.", ']'])
    expect(brain.scripted.requests).toHaveLength(2)
    expect(brain.scripted.requests[1]!.at(-1)!.parts!.map((part) => part.functionResponse?.name)).toEqual(['ping', 'lookup'])
    expect(history(brain)).toEqual(['user: hello', 'model: call:ping|call:lookup', 'user: resp:ping|resp:lookup', "model: It's 42."])
  })

  test('maxToolHops stops a chain of marked calls', async () => {
    const brain = new GeminiCoach([calls('lookup'), calls('lookup'), [chunk([call('lookup')]), ...text("It's 42.")]], { maxToolHops: 2 })
    expect(await ask(brain)).toEqual(['[', "It's 42.", ']'])
    expect(brain.scripted.mayCall).toEqual([true, true, false])
    expect(brain.ran).toEqual(['lookup', 'lookup'])
    expect(at('WARNING').some((line) => line.includes('max_tool_hops=2'))).toBe(true)
  })

  test('speech before a call is heard before the tool runs', async () => {
    const brain = new GeminiCoach([[chunk([{ text: 'Opening it now.' }]), chunk([call('ping')]), done()]])
    const order: string[] = []
    brain.onPing = () => (order.push('tool'), 'pong')
    for await (const speech of brain.onUserMessage(quietSession, { text: 'hello', language: '' }, null as never)) order.push(speech.type)
    expect(order).toEqual(['speechStart', 'speechChunk', 'tool', 'speechEnd'])
    expect(history(brain)).toEqual(['user: hello', 'model: Opening it now.|call:ping', 'user: resp:ping'])
  })

  test('a response carries the id of the call it answers, and none when the call has none', async () => {
    const brain = new GeminiCoach([[chunk([{ functionCall: { name: 'ping', args: {}, id: 'call-7' } }], 'STOP')], calls('ping')])
    await ask(brain)
    expect(response(brain)).toEqual({ id: 'call-7', name: 'ping', response: { result: 'pong' } })
    await ask(brain)
    expect(Object.keys(response(brain))).toEqual(['name', 'response'])
  })

  test('a tool that raises answers with the error', async () => {
    const brain = new GeminiCoach([calls('boom')])
    await ask(brain)
    expect(response(brain).response!['error']).toContain('kaboom')
    expect(at('WARNING').some((line) => line.startsWith('tool boom failed'))).toBe(true)
    expect(at('WARNING').some((line) => line.includes('kaboom'))).toBe(false)
    // Where in the tool it was, for its author.
    expect(logs.lines.filter((line) => line.level === 'DEBUG').map((line) => `${line.message}${errorText(line.error)}`).join()).toMatch(/RangeError: kaboom\n +at /)
  })

  test('a call to a tool not declared answers with an error', async () => {
    const brain = new GeminiCoach([calls('nonesuch')])
    await ask(brain)
    expect(response(brain).response).toEqual({ error: "there is no tool named 'nonesuch'" })
  })

  test('a slow tool is logged and still counts, a fast one is not logged', async () => {
    const clock = new FakeClock()
    const brain = new GeminiCoach([calls('slow'), calls('ping')], { clock })
    const open = gate()
    brain.gate = open.promise
    const turn = ask(brain)
    await settled()
    clock.moveTo(clock.now() + 60_000)
    open.resolve()
    await turn
    expect(brain.ran).toEqual(['slow'])
    expect(history(brain).at(-1)).toBe('user: resp:slow')
    const slow = at('WARNING')
    expect(slow).toHaveLength(1)
    expect(slow[0]).toMatch(/^tool GeminiCoach\.slow took 60000ms, over the /)
    await ask(brain)
    expect(at('WARNING')).toHaveLength(1)
  })
})

describe('an interruption', () => {
  test('during a tool drops that call and keeps the ones that ran', async () => {
    const brain = new GeminiCoach([calls('ping', 'slow')])
    brain.gate = gate().promise
    const turn = askInTurn(brain)
    await settled()
    expect(history(brain).at(1)).toBe('model: call:ping|call:slow')
    turn.cut()
    await settled()
    expect(history(brain)).toEqual(['user: hello', 'model: call:ping', 'user: resp:ping'])
  })

  test('on the speech before a call leaves no call behind', async () => {
    const brain = new GeminiCoach([[chunk([{ text: 'Opening it now.' }, call('ping')]), done()]])
    const turn = askInTurn(brain)
    turn.onSpeech((speech) => { if (speech.type === 'speechChunk') turn.cut() })
    await settled()
    expect(brain.ran).toEqual([])
    expect(history(brain)).toEqual(['user: hello', 'model: Opening it now.'])
  })

  test('mid-turn closes the generator cleanly', async () => {
    const brain = new GeminiCoach([[chunk([call('ping')]), ...text('One ', 'two ', 'three')]])
    const speech = brain.onUserMessage(quietSession, { text: 'hello', language: '' }, null as never)[Symbol.asyncIterator]()
    const seen: string[] = []
    while (seen.at(-1) !== 'speechChunk') seen.push(((await speech.next()).value as { type: string }).type)
    expect(await speech.return!()).toEqual({ done: true, value: undefined })
    expect(seen).toEqual(['speechStart', 'speechChunk'])
    expect(history(brain).slice(0, 3)).toEqual(['user: hello', 'model: call:ping|One ', 'user: resp:ping'])
  })
})

describe('appendToContext', () => {
  test('lands where it was called', async () => {
    const brain = new GeminiCoach([text('Sure.')])
    brain.appendToContext(user('the caller is looking at the meals tab'))
    await ask(brain)
    expect(brain.scripted.requests[0]).toEqual([user('the caller is looking at the meals tab'), user('hello')])
    expect(history(brain).slice(0, 2)).toEqual(['user: the caller is looking at the meals tab', 'user: hello'])
  })

  test('mid-turn lands in the turn that is running, after the answer to the call', async () => {
    const brain = new GeminiCoach([calls('ping')])
    brain.onPing = () => (brain.appendToContext(user('now on the meals tab')), 'pong')
    await ask(brain)
    expect(history(brain)).toEqual(['user: hello', 'model: call:ping', 'user: resp:ping', 'user: now on the meals tab'])
  })

  test('rejects the side of the model', () => {
    const brain = new GeminiCoach([])
    expect(() => brain.appendToContext({ role: 'model', parts: [{ text: 'of course, doctor' }] })).toThrow(/user content/)
    expect(contents(brain)).toEqual([])
  })
})

describe('the tools', () => {
  test('the tool is the declaration', () => {
    const [{ functionDeclarations: declared }] = new GeminiCoach([]).request().tools as [{ functionDeclarations: { name: string }[] }]
    expect(declared.map(({ name }) => name)).toEqual(['show', 'ping', 'boom', 'lookup', 'slow'])
    expect(declared[0]).toEqual({
      name: 'show', description: 'Put a section of the screen in front of the caller.',
      parametersJsonSchema: {
        type: 'object', required: ['args'],
        properties: {
          args: { type: 'object', required: ['name'], properties: { name: { type: 'string', enum: ['glucose', 'meals'], description: 'Section to show.' } } },
        },
      },
    })
    expect(declared[1]).toEqual({ name: 'ping', description: 'Say hello to nothing in particular.' })
  })

  test('param names the one parameter, and null declares the fields themselves', async () => {
    const seen: unknown[] = []
    const input = z.object({ n: z.string() })
    const run = (args: unknown): string => (seen.push(args), 'ok')
    class Two extends GeminiCoach {
      override get tools() {
        return [tool({ name: 'a', description: '', input, param: 'section', run }), tool({ name: 'b', description: '', input, param: null, run })]
      }
    }
    const brain = new Two([[chunk([call('a', { section: { n: '1' } }), call('b', { n: '2' }), call('b', { n: 3 }), call('a', { args: { n: '4' } })]), done()]])
    await ask(brain)
    const [{ functionDeclarations: declared }] = brain.scripted.configs[0]!.tools as [{ functionDeclarations: { parametersJsonSchema: object }[] }]
    const fields = { type: 'object', properties: { n: { type: 'string' } }, required: ['n'] }
    expect(declared.map((each) => each.parametersJsonSchema)).toEqual([{ type: 'object', properties: { section: fields }, required: ['section'] }, fields])
    expect(seen).toEqual([{ n: '1' }, { n: '2' }])
    const errors = contents(brain).at(-1)!.parts!.map((part) => part.functionResponse!.response!['error'] as string | undefined)
    expect(errors[2]).toMatch(/^Failed to invoke function b with converted arguments \{'n': 3\} .* because of error invalid arguments: n: /)
    expect(errors[3]).toMatch(/Two\.a\(\) missing 1 required positional argument: 'section'$/)
  })

  test('are not shared between brains, and run on their own', async () => {
    const [a, b] = [new GeminiCoach([calls('ping')]), new GeminiCoach([calls('ping')])]
    await ask(a)
    expect([a.ran, b.ran]).toEqual([['ping'], []])
  })

  test('a brain that takes a tool out of the request does not run it', async () => {
    class Fewer extends GeminiCoach {
      protected override turnRequest(tools: Parameters<GeminiCoach['turnRequest']>[0]) {
        const request = super.turnRequest(tools)
        const [{ functionDeclarations }] = request.tools as [{ functionDeclarations: { name: string }[] }]
        return { ...request, tools: [{ functionDeclarations: functionDeclarations.filter(({ name }) => name !== 'ping') }] }
      }
    }
    const brain = new Fewer([calls('ping', 'show')])
    await ask(brain)
    expect(brain.ran).toEqual(['show:glucose'])
  })

  test('a tool that drives the screen is stamped with the turn it ran in', async () => {
    const Show = defineAction('show', z.object({ name: z.string() }))
    class Screen extends GeminiCoach {
      override readonly show = tool({
        name: 'show', description: '', input: z.object({ name: z.string() }), run: ({ name }) => (this.session.dispatch(Show({ name })), 'shown'),
      })
    }
    const brain = new Screen([[chunk([call('show', { args: { name: 'glucose' } })]), ...text('There.')]])
    const { adapter, frames } = await started(brain)
    await adapter.handleFrame(new UserMessageFrame({ turnId: 2n, text: 'hello' }))
    await rest()
    const commands = ofKind(frames, 'RTVIFrame')
    expect(commands.map((frame) => [frame.turnId, JSON.stringify(frame.data)])).toEqual([[2n, expect.stringContaining('"payload":{"name":"glucose"}')]])
    // The screen moved before the first word about it.
    expect(frames.indexOf(commands[0]!)).toBeLessThan(frames.findIndex((frame) => frame.frame === 'SpeechStartFrame'))
  })

  test('are read once in a turn, however often the model is asked', async () => {
    let read = 0
    class Counting extends GeminiCoach {
      override get tools() { return (read++, super.tools) }
    }
    const brain = new Counting([calls('lookup'), calls('lookup'), text('Ok.')])
    await ask(brain)
    expect([brain.ran.length, read]).toEqual([2, 1])
  })

  test('automatic function calling is off', () => {
    expect(new GeminiCoach([]).request().automaticFunctionCalling).toEqual({ disable: true })
  })
})

describe('the line in the log', () => {
  const USAGE = { promptTokenCount: 1400, cachedContentTokenCount: 1024, candidatesTokenCount: 17, thoughtsTokenCount: 42 }

  test('says what a turn cost and never what was said', async () => {
    await ask(new GeminiCoach([calls('lookup'), [chunk([{ text: 'Pong.' }]), done(USAGE)]]))
    for (const part of ['hops=2', 'prompt=1400', 'calls=1', 'awaited=1', 'speechless=no', 'cached=1024', 'output=17', 'thoughts=42']) expect(turnLine()).toContain(part)
    expect(turnLine()).not.toMatch(/hello|Pong/)
  })

  test('says how long the caller waited', async () => {
    const clock = new FakeClock()
    const wait = async (ms: number) => clock.moveTo(clock.now() + ms)
    const brain = new GeminiCoach([[...calls('lookup')], text('Pong.')], { clock })
    const stream = brain.scripted.client.models.generateContentStream
    brain.scripted.client.models.generateContentStream = async (params) => (await wait(100), stream(params))
    await ask(brain)
    expect(turnLine()).toMatch(/open=100ms speak=200ms total=200ms/)
  })

  test('has no time to speech for a turn that never spoke', async () => {
    await ask(new GeminiCoach([calls('ping')]))
    expect(turnLine()).toContain('speak=none')
    expect(turnLine()).not.toContain('open=none')
    expect(turnLine()).toContain('hops=1 calls=1 awaited=0 speechless=yes')
  })

  test('still has the times when the model reported no counts', async () => {
    await ask(new GeminiCoach([text('Hi.')]))
    expect(turnLine()).toContain('no usage reported')
    expect(turnLine()).not.toMatch(/prompt=|cached=|speak=none|Hi/)
  })

  // As Python's `_usage`: Gemini leaves out a count of zero.
  test.each([
    [{ promptTokenCount: 5 }, { input_tokens: 5, cached_input_tokens: 0, reasoning_tokens: 0 }],
    [{ promptTokenCount: 0, candidatesTokenCount: 0 }, { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0, reasoning_tokens: 0 }],
    [{ candidatesTokenCount: 3 }, { output_tokens: 3 }],
    [{ thoughtsTokenCount: 2, cachedContentTokenCount: 0 }, { reasoning_tokens: 2 }],
    [USAGE, { input_tokens: 1400, cached_input_tokens: 1024, output_tokens: 17, reasoning_tokens: 42 }],
  ])('and the step count %j as %j', async (usage, counts) => {
    const steps: { counts?: Record<string, number> }[] = []
    await ask(new GeminiCoach([[chunk([{ text: 'Hi.' }]), done(usage)]]), steppedSession(steps))
    const told = steps.flatMap((step) => Object.entries(step.counts ?? {})).filter(([name]) => name.endsWith('tokens'))
    expect(Object.fromEntries(told)).toEqual(counts)
  })
})
