/**
 * Port of `unit/test_gemini_leaked_call.py`, its whole turns: a call that Gemini writes as text is never spoken, and
 * the turn recovers. The rules for one text alone, `_looks_like_call` and `_Unit.release`, are in `call-guard.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { RETRY_TEXT } from '../../src/voice/index.ts'
import { ask, askInTurn, call, chunk, done, GeminiCoach, history, text, type Chunk, type Step } from '../support/gemini-model.ts'
import { quietSession, settled } from '../support/voice-model.ts'
import { captureLogs } from '../support/session.ts'

/** What a model wrote as text, word for word. */
const LEAKED = 'certain_tool_call\n  "name": "default_api:read_screen",\n  "arguments": {}\n}'

let logs: ReturnType<typeof captureLogs>
beforeEach(() => { logs = captureLogs() })
afterEach(() => logs.stop())
const warnings = (): string[] => logs.lines.filter(({ level }) => level === 'WARNING').map(({ message }) => message)
/** No line above DEBUG holds what the model wrote. */
const quiet = (words: string): void => expect(logs.lines.filter((line) => line.level !== 'DEBUG' && JSON.stringify(line).includes(words))).toEqual([])

const sayAndCall = (words: string, name = 'ping'): Chunk[] => [chunk([{ text: words }]), chunk([call(name)]), done()]
const malformed = (reason = 'MALFORMED_FUNCTION_CALL'): Chunk => chunk([], reason)

/** One turn: the brain, the speech, how often the model was asked, and whether the last request had the note. */
async function run(...answers: Step[][]) {
  const brain = new GeminiCoach(answers)
  const { log, requests } = brain.scripted
  const spoken: string[] = []
  for await (const speech of brain.onUserMessage(quietSession, { text: 'hello', language: '' }, null as never)) {
    if (speech.type === 'speechChunk') log.push(`spoke:${speech.text}`)
    if (speech.type === 'speechEnd') log.push('end')
    spoken.push(speech.type === 'speechStart' ? '[' : speech.type === 'speechEnd' ? ']' : speech.text)
  }
  return { brain, spoken, log, asked: requests.length, noted: requests.at(-1)!.at(-1)!.parts![0]!.text === RETRY_TEXT }
}

describe('a call written as text', () => {
  test('is not spoken and the turn asks again', async () => {
    const { brain, spoken, asked, noted } = await run(text(...LEAKED.split(' ')), sayAndCall('Opening it.'))
    expect(spoken).toEqual(['[', 'Opening it.', ']'])
    expect(brain.ran).toEqual(['ping'])
    expect([asked, noted]).toEqual([2, true])
    expect(brain.scripted.requests[1]!.at(-1)).toEqual({ role: 'user', parts: [{ text: RETRY_TEXT }] })
    expect(history(brain)).toEqual(['user: hello', 'model: Opening it.|call:ping', 'user: resp:ping'])
    expect(warnings().some((line) => line.includes('function call as text'))).toBe(true)
    quiet('read_screen')
  })

  test('a malformed function call asks again', async () => {
    const { brain, spoken, asked } = await run([malformed()], text('Here it is.'))
    expect(spoken).toEqual(['[', 'Here it is.', ']'])
    expect(asked).toBe(2)
    expect(history(brain)).toEqual(['user: hello', 'model: Here it is.'])
  })

  test('a malformed response asks again', async () => {
    const { spoken, asked, noted } = await run(
      [chunk([{ text: 'Let me get the details.' }]), malformed('MALFORMED_RESPONSE')], sayAndCall("Here's the price breakup."),
    )
    expect(spoken).toEqual(['[', 'Let me get the details.', ']', '[', "Here's the price breakup.", ']'])
    expect([asked, noted]).toEqual([2, true])
  })

  test.each(['SAFETY', 'MAX_TOKENS', 'UNEXPECTED_TOOL_CALL', 'SOMETHING_NEW'])('an answer that ends for %s is not asked for again', async (reason) => {
    const { spoken, asked } = await run([chunk([], reason)], text('never asked for'))
    expect([spoken, asked]).toEqual([[], 1])
  })

  test('speech before a malformed call stays spoken and heard', async () => {
    const { brain, spoken, asked } = await run([chunk([{ text: 'Sure, opening it.' }]), malformed()], sayAndCall('Done.'))
    expect(spoken).toEqual(['[', 'Sure, opening it.', ']', '[', 'Done.', ']'])
    expect(asked).toBe(2)
    expect(history(brain).slice(0, 2)).toEqual(['user: hello', 'model: Sure, opening it.'])
  })

  test('it asks once, and a second leak ends the turn silent', async () => {
    const { brain, spoken, asked } = await run(text(LEAKED), text('```tool_code\nping()\n```'))
    expect([spoken, asked, history(brain)]).toEqual([[], 2, ['user: hello']])
  })

  test('a leak the model recovers from itself is not asked again', async () => {
    const { brain, spoken, asked, noted } = await run([chunk([{ text: '{"name": "lookup"}' }]), chunk([call('lookup')]), done()], text('Pong.'))
    expect(spoken).toEqual(['[', 'Pong.', ']'])
    expect([asked, noted]).toEqual([2, false])
    expect(history(brain)).toEqual(['user: hello', 'model: call:lookup', 'user: resp:lookup', 'model: Pong.'])
  })
})

describe('speech is not held', () => {
  test.each([
    ['english', ['Sure, the tool ', 'is {ready} ', 'and default_api is fine.']],
    ['devanagari', ['दुबई वाली ट्रिप ', 'खोल रही हूँ, ', '{एक पल}।']],
    ['digit', ['3 options: ', 'tool_call is a word here.']],
  ])('it is spoken the moment it arrives: %s', async (_, pieces) => {
    const { spoken, log } = await run(text(...pieces))
    expect(spoken).toEqual(['[', ...pieces, ']'])
    expect(log).toEqual([...pieces.flatMap((piece) => [`model:${piece}`, `spoke:${piece}`]), 'model:', 'end'])
  })

  test('an opening brace that is speech is released', async () => {
    const { brain, spoken, log, asked } = await run(text('{', 'Dubai} is open, ', 'shall I continue?'))
    expect(spoken).toEqual(['[', '{', 'Dubai} is open, ', 'shall I continue?', ']'])
    expect(log.slice(0, 4)).toEqual(['model:{', 'model:Dubai} is open, ', 'spoke:{', 'spoke:Dubai} is open, '])
    expect(asked).toBe(1)
    expect(history(brain).at(-1)).toBe('model: {|Dubai} is open, |shall I continue?')
  })

  test.each([
    ['an opening', 'Default', ['Default']],
    ['a tail', 'Use the default', ['Use the ', 'default']],
  ])('%s held to the end of its answer is spoken', async (_, words, pieces) => {
    const { spoken, asked } = await run(text(words))
    expect([spoken, asked]).toEqual([['[', ...pieces, ']'], 1])
  })
})

describe('a call written as text after speech began', () => {
  test('is cut where it begins and the turn asks again', async () => {
    const { brain, spoken, asked, noted } = await run(text('Sure, opening it. ', 'default_api:read_screen()\n{"x": 1}'), sayAndCall("It's open."))
    expect(spoken).toEqual(['[', 'Sure, opening it. ', ']', '[', "It's open.", ']'])
    expect(brain.ran).toEqual(['ping'])
    expect([asked, noted]).toEqual([2, true])
    expect(history(brain)).toEqual(['user: hello', 'model: Sure, opening it. ', "model: It's open.|call:ping", 'user: resp:ping'])
    expect(warnings().some((line) => line.includes('after speech began'))).toBe(true)
    quiet('read_screen')
  })

  test('the speech ends at the cut, not at the end of the answer', async () => {
    const { log } = await run(text('Sure. ', 'certain_tool_call', ' "name": "ping"', '}'), text('Ok.'))
    expect(log.slice(0, 4)).toEqual(['model:Sure. ', 'spoke:Sure. ', 'model:certain_tool_call', 'end'])
  })

  test.each([
    ['default_api', ['Sure. default', '_api:read_screen()']],
    ['certain_tool_call', ['Sure. certain_', 'tool_call']],
    ['fence', ['Sure. `', '``tool_code\nping()\n```']],
    ['json-key', ['Sure. {"na', 'me": "ping"}']],
    ['json-brace', ['Sure. {', '"name": "ping"}']],
    ['tag', ['Sure. <tool', '_call>ping</tool_call>']],
  ])('a marker split across chunks is still cut: %s', async (_, pieces) => {
    const { brain, spoken, log } = await run(text(...pieces), text('Ok.'))
    expect(spoken).toEqual(['[', 'Sure. ', ']', '[', 'Ok.', ']'])
    expect(log.slice(0, 2)).toEqual([`model:${pieces[0]}`, 'spoke:Sure. '])
    expect(history(brain)).toEqual(['user: hello', 'model: Sure. ', 'model: Ok.'])
  })

  test('a held tail that turns out to be speech goes out whole', async () => {
    const { brain, spoken, log, asked } = await run(text('The default', ' plan is fine.'))
    expect(spoken).toEqual(['[', 'The ', 'default', ' plan is fine.', ']'])
    expect(log.slice(0, 2)).toEqual(['model:The default', 'spoke:The '])
    expect(asked).toBe(1)
    expect(history(brain).at(-1)).toBe('model: The default| plan is fine.')
  })

  test('an interruption after the cut keeps what was heard', async () => {
    const brain = new GeminiCoach([text('Sure. ', 'default_api:read_screen', '()'), text('Ok.')])
    const turn = askInTurn(brain)
    turn.onSpeech((speech) => { if (speech.type === 'speechEnd') turn.cut() })
    await turn.finished
    await settled()
    expect(turn.spoken()).toEqual(['[', 'Sure. ', ']'])
    expect(history(brain)).toEqual(['user: hello', 'model: Sure. '])
  })

  test('in a unit that also called is not asked again', async () => {
    const { brain, spoken, asked, noted } = await run([chunk([{ text: 'Sure. default_api:lookup()' }]), chunk([call('lookup')]), done()], text('Pong.'))
    expect(spoken).toEqual(['[', 'Sure. ', ']', '[', 'Pong.', ']'])
    expect([asked, noted]).toEqual([2, false])
    expect(history(brain)).toEqual(['user: hello', 'model: Sure. |call:lookup', 'user: resp:lookup', 'model: Pong.'])
  })
})

test('the note is not in the next turn', async () => {
  const brain = new GeminiCoach([text(LEAKED), text('Ok.'), text('Yes.')])
  await ask(brain)
  await ask(brain)
  expect(JSON.stringify(brain.scripted.requests[2])).not.toContain(RETRY_TEXT.slice(0, 20))
})
