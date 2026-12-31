/** `Stage.cued` in turns that are cut or fail: JavaScript cannot stop code that waits, as Python does. */
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { Brain, SpeechChunk, SpeechEnd, SpeechStart, type Session, type Speech, type UserMessage } from '../../../src/index.ts'
import { InterruptionFrame, UserMessageFrame } from '../../../src/wire/frames.ts'
import { openCall, rest, startFrame, textOf } from '../../support/adapter.ts'
import { captureLogs } from '../../support/session.ts'
import { makeStage, speech } from '../../support/stage.ts'

let logs: ReturnType<typeof captureLogs>
beforeEach(() => void (logs = captureLogs()))
afterEach(() => logs.stop())

/** A model that says one piece, then waits until it is let go. */
function model() {
  const gate = Promise.withResolvers<void>()
  const seen: string[] = []
  async function* turn(): AsyncGenerator<Speech, void, void> {
    try {
      yield new SpeechStart()
      yield new SpeechChunk('{show: One} One two three four. ')
      seen.push('waits')
      await gate.promise
      seen.push('goes on')
      yield new SpeechChunk('{show: Two} Five six seven eight.')
      seen.push('not stopped')
      yield new SpeechEnd()
    } finally {
      seen.push('cleaned up')
    }
  }
  return { gate, seen, turn }
}

describe('a turn that is cut', () => {
  /** The Stage's generator is the turn, or inside one of the customer's, which passes nothing on while it waits. */
  test.each(['alone', 'inside another'])('sends no cue afterwards: %s', async (where) => {
    const { stage, sent } = makeStage()
    const { gate, seen, turn } = model()
    class Shop extends Brain {
      override onUserMessage(_session: Session, _msg: UserMessage): AsyncGenerator<Speech, void, void> {
        const cued = stage.cued(turn())
        if (where === 'alone') return cued
        return (async function* () { yield* cued })()
      }
    }
    const call = openCall(new Shop())
    await call.receive(startFrame())
    await call.receive(new UserMessageFrame({ turnId: 2n, text: 'hi' }))
    await rest()
    expect(seen).toEqual(['waits'])
    expect(sent).toHaveLength(1)
    const before = textOf(call.frames)
    await call.receive(new InterruptionFrame({ throughTurn: 2n }))
    await rest()
    gate.resolve()
    await rest()
    expect(sent).toHaveLength(1)
    expect(textOf(call.frames)).toBe(before)
    expect(seen).toEqual(['waits', 'goes on', 'cleaned up'])
    expect(logs.lines.filter(({ level }) => level === 'WARNING' || level === 'ERROR')).toEqual([])
  })
})

describe('return()', () => {
  test('while the model waits stops it, and comes back once it is cleaned up', async () => {
    const { stage, sent } = makeStage()
    const { gate, seen, turn } = model()
    const cued = stage.cued(turn())
    await cued.next()
    await cued.next()
    const waits = cued.next()
    await rest()
    let isBack = false
    const back = cued.return().then(() => { isBack = true })
    await rest()
    expect(isBack).toBe(false)
    gate.resolve()
    await back
    expect(await waits).toEqual({ done: true, value: undefined })
    expect(seen).toEqual(['waits', 'goes on', 'cleaned up'])
    expect(sent).toHaveLength(1)
  })

  test('tells an iterator that waits at once, without its next piece', async () => {
    const calls: string[] = []
    const never = new Promise<never>(() => {})
    const source = { next: () => never, return: async (): Promise<never> => { calls.push('return'); throw new Error('nobody waits for this') } }
    const cued = makeStage().stage.cued({ [Symbol.asyncIterator]: () => source })
    void cued.next()
    await rest()
    void cued.return()
    expect(calls).toEqual(['return'])
    await rest()
  })

  test('before the first step reads nothing', async () => {
    let isAsked = false
    const cued = makeStage().stage.cued({ [Symbol.asyncIterator]() { isAsked = true; return speech(['x']) } })
    expect(await cued.return()).toEqual({ done: true, value: undefined })
    expect(await cued.next()).toEqual({ done: true, value: undefined })
    expect(isAsked).toBe(false)
  })

  test('steps on through what the model yields while it cleans up, but not for ever', async () => {
    let yields = 0
    async function* stubborn(limit: number): AsyncGenerator<Speech, void, void> {
      try {
        yield new SpeechStart()
      } finally {
        for (let i = 0; i < limit; i++) {
          yields++
          yield new SpeechChunk('x')
        }
        yields += 1_000
      }
    }
    for (const [limit, expected] of [[3, 1_003], [Infinity, 101]] as const) {
      yields = 0
      const cued = makeStage().stage.cued(stubborn(limit))
      await cued.next()
      await cued.return()
      expect(yields).toBe(expected)
    }
  })
})

test('`await using` stops it', async () => {
  const { seen, turn } = model()
  {
    await using cued = makeStage().stage.cued(turn())
    await cued.next()
  }
  expect(seen).toEqual(['cleaned up'])
})

describe('errors', () => {
  test('of the model come out, after what it said', async () => {
    const { stage, sent } = makeStage()
    const failed = new Error('the model failed')
    async function* turn(): AsyncGenerator<Speech, void, void> {
      yield new SpeechStart()
      yield new SpeechChunk('{show: One} One two three four. ')
      throw failed
    }
    const cued = stage.cued(turn())
    await cued.next()
    await cued.next()
    await expect(cued.next()).rejects.toBe(failed)
    expect(await cued.next()).toEqual({ done: true, value: undefined })
    expect(sent).toHaveLength(1)
  })

  test('of a callback come out, and the model is stopped', async () => {
    const failed = new Error('no page')
    const { stage } = makeStage({ dispatch: () => { throw failed } })
    const { seen, turn } = model()
    const cued = stage.cued(turn())
    await cued.next()
    await expect(cued.next()).rejects.toBe(failed)
    expect(seen).toEqual(['cleaned up'])
  })

  test('thrown into it stop the model too', async () => {
    const { seen, turn } = model()
    const cued = makeStage().stage.cued(turn())
    await cued.next()
    const mine = new Error('mine')
    await expect(cued.throw(mine)).rejects.toBe(mine)
    expect(seen).toEqual(['cleaned up'])
    expect(await cued.next()).toEqual({ done: true, value: undefined })
  })

  test('that nobody waits for are not unhandled', async () => {
    const cued = makeStage().stage.cued({ [Symbol.asyncIterator]: () => { throw new Error('broken') } })
    void cued.next()
    await rest()
  })
})

test('it passes the same start and end on, and speech of a kind it does not know', async () => {
  const [start, end] = [new SpeechStart(), new SpeechEnd()]
  const odd = { type: 'later' } as unknown as Speech
  async function* turn(): AsyncGenerator<Speech, void, void> {
    yield start
    yield odd
    yield end
  }
  const out: Speech[] = []
  for await (const piece of makeStage().stage.cued(turn())) out.push(piece)
  expect(out[0]).toBe(start)
  expect(out[1]).toBe(odd)
  expect(out[2]).toBe(end)
})

test('half a character waits for its other half', async () => {
  const { stage } = makeStage()
  const texts: string[] = []
  for await (const piece of stage.cued(speech(['a \ud83d', '\udecf b']))) if (piece.type === 'speechChunk') texts.push(piece.text)
  expect(texts).toEqual(['a ', '\u{1f6cf} b'])
})
