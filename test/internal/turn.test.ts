/** One turn by itself: what is cut, what is closed, and when its signal aborts. */
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { SpeechChunk, type Speaking, type Speech, type Turn } from '../../src/events.ts'
import { currentCall } from '../../src/internal/context.ts'
import { abortError, raceAbort, TurnRun } from '../../src/internal/turn.ts'
import { CONTEXT, rest } from '../support/adapter.ts'
import { captureLogs } from '../support/session.ts'

let logs: ReturnType<typeof captureLogs>
let strays: unknown[]
const stray = (error: unknown): void => void strays.push(error)
beforeEach(() => {
  logs = captureLogs()
  strays = []
  process.on('unhandledRejection', stray)
})
afterEach(async () => {
  logs.stop()
  await rest()
  process.off('unhandledRejection', stray)
  expect(strays).toEqual([])
})

function turn(speak: (turn: Turn) => unknown, onSpeech?: (speech: Speech) => void) {
  const events: string[] = []
  const run = new TurnRun({
    turnId: 7,
    context: CONTEXT,
    speak: (t) => speak(t) as Speaking,
    onSpeech: onSpeech ?? ((s) => void events.push((s as SpeechChunk).text)),
    onSettled: (how, error) => void events.push(error === undefined ? how : `${how}: ${(error as Error).message}`),
  })
  return { run, events }
}
const never = new Promise<never>(() => {})
const say = (text: string) => new SpeechChunk(text)

describe('a turn that is left alone', () => {
  test('speaks, settles once, and aborts its signal after the generator has finished', async () => {
    const seen: unknown[] = []
    const { run, events } = turn(async function* ({ signal }) {
      try {
        yield say('a')
        await null
        yield say('b')
      } finally {
        await null
        seen.push(signal.aborted)
      }
    })
    await run.start()
    expect(events).toEqual(['a', 'b', 'done'])
    expect(seen).toEqual([false])
    expect(run.signal.reason).toMatchObject({ name: 'AbortError' })
    run.cut()
    expect(events).toHaveLength(3)
  })

  test.each<[string, () => unknown, string]>([
    ['nothing', () => undefined, 'done'],
    ['null', () => null, 'done'],
    ['a promise', async () => {}, 'done'],
    ['a promise that rejects', async () => { throw new Error('late') }, 'failed: late'],
    ['a throw at once', () => { throw new Error('early') }, 'failed: early'],
    ['a generator that throws', async function* () { throw new Error('inside') }, 'failed: inside'],
    ['an iterator whose next throws', () => ({ [Symbol.asyncIterator]: () => ({ next() { throw new Error('sync') } }) }), 'failed: sync'],
    ['text', () => 'hello', 'failed: a speaking callback returned a string. Write it as an `async *` method that yields speech, or return nothing.'],
    ['a generator that is not async', function* () { yield say('x') }, 'failed: a speaking callback returned an object. Write it as an `async *` method that yields speech, or return nothing.'],
  ])('ends as it should when the callback gives %s', async (_name, speak, expected) => {
    const { run, events } = turn(speak)
    await run.start()
    expect(events).toEqual([expected])
    expect(run.signal.aborted).toBe(true)
  })

  test('waits for a promise that yields nothing', async () => {
    const gate = Promise.withResolvers<void>()
    const { run, events } = turn(() => gate.promise)
    void run.start()
    await rest()
    expect([events, run.signal.aborted]).toEqual([[], false])
    gate.resolve()
    await rest()
    expect(events).toEqual(['done'])
  })

  test('says so when a promise holds speech that nobody will hear', async () => {
    const { run } = turn(async () => ({ [Symbol.asyncIterator]: () => ({}) }))
    await run.start()
    expect(logs.lines[0]).toMatchObject({ level: 'WARNING', message: expect.stringContaining('promise of speech') })
  })
})

describe('speech that is refused', () => {
  const refuse = (): never => { throw new Error('refused') }

  test('settles first, then runs the cleanup, then aborts', async () => {
    const seen: string[] = []
    const { run, events } = turn(async function* ({ signal }) {
      try {
        yield say('x')
        seen.push('went on')
      } finally {
        seen.push(`${events.join()} aborted=${signal.aborted}`)
      }
    }, refuse)
    await run.start()
    expect(seen).toEqual(['failed: refused aborted=false'])
    expect(run.signal.aborted).toBe(true)
  })

  test('a cleanup that throws too is logged, and changes nothing', async () => {
    const { run, events } = turn(async function* () {
      try { yield say('x') } finally { throw new Error('cleanup') }
    }, refuse)
    await run.start()
    expect(events).toEqual(['failed: refused'])
    expect(logs.lines).toMatchObject([{ level: 'ERROR', message: 'brain: the cleanup of turn 7 failed' }])
  })

  test('a cut during the cleanup aborts the signal', async () => {
    const { run, events } = turn(async function* ({ race }) {
      try { yield say('x') } finally { await race(never).catch(() => {}) }
    }, refuse)
    const finished = run.start()
    await rest()
    run.cut()
    await finished
    expect(events).toEqual(['failed: refused'])
  })
})

describe('a cut', () => {
  test('is one step: settled and aborted before cut() returns', async () => {
    const { run, events } = turn(async function* ({ race }) {
      yield say('a')
      await race(never)
    })
    const finished = run.start()
    await rest()
    run.cut()
    run.cut()
    expect([events, run.signal.aborted]).toEqual([['a', 'cut'], true])
    await finished
    expect(events).toEqual(['a', 'cut'])
    expect(logs.lines.filter((l) => l.level !== 'DEBUG')).toEqual([])
  })

  test('nothing it yields later is looked at, and its cleanup runs, also when it yields there', async () => {
    const gate = Promise.withResolvers<void>()
    const seen: string[] = []
    const { run, events } = turn(async function* () {
      try {
        yield say('a')
        await gate.promise // ignores the signal
        yield say('late')
        seen.push('went on')
      } finally {
        yield say('from finally')
        seen.push('cleaned up')
      }
    })
    const finished = run.start()
    await rest()
    run.cut()
    gate.resolve()
    await finished
    expect([events, seen]).toEqual([['a', 'cut'], ['cleaned up']])
  })

  test('while the generator waits at a yield, which is right after what it said', async () => {
    const seen: string[] = []
    let run!: TurnRun
    const made = turn(async function* () {
      try {
        yield say('a')
        seen.push('went on')
      } finally {
        seen.push('cleaned up')
      }
    }, () => run.cut())
    run = made.run
    await run.start()
    expect([made.events, seen]).toEqual([['cut'], ['cleaned up']])
  })

  test('in which the cleanup fails: an error, wherever the generator stood', async () => {
    for (const at of ['yield', 'await']) {
      const { run } = turn(async function* ({ race }) {
        try {
          yield say('a')
          await race(never)
        } finally {
          throw new TypeError(at)
        }
      }, () => at === 'yield' && run.cut())
      const finished = run.start()
      await rest()
      run.cut()
      await finished
      expect(logs.lines.filter((l) => l.level === 'ERROR').at(-1)).toMatchObject({
        message: 'brain: turn 7 failed after it was interrupted', error: { message: at },
      })
    }
  })

  test('before the start: the brain is never asked', async () => {
    let asked = false
    const { run, events } = turn(() => void (asked = true))
    run.cut()
    await run.start()
    expect([asked, events]).toEqual([false, ['cut']])
  })

  test('a failure after it is an error, unless it only says that it was aborted', async () => {
    for (const [error, level] of [
      [new Error('Request was aborted.'), 'DEBUG'],
      [abortError('x'), 'DEBUG'],
      [new TypeError('a real bug'), 'ERROR'],
    ] as const) {
      const gate = Promise.withResolvers<void>()
      const { run, events } = turn(async function* () { await gate.promise })
      const finished = run.start()
      run.cut()
      gate.reject(error)
      await finished
      expect(events).toEqual(['cut'])
      expect(logs.lines.at(-1)).toMatchObject({ level, error })
    }
  })

  test('a generator that never stops yielding is given up on', async () => {
    const { run } = turn(() => ({
      [Symbol.asyncIterator]: () => ({
        next: () => Promise.resolve({ done: false, value: say('again') }),
        return: async () => ({ done: false, value: say('again') }),
      }),
    }))
    void run.start()
    run.cut()
    await rest()
    expect(logs.lines).toMatchObject([{ level: 'WARNING', message: expect.stringContaining('giving up') }])
  })
})

test('the first step, the later ones, the cleanup and the abort listeners run in the context of the turn', async () => {
  const seen: string[] = []
  const note = (what: string): void => void seen.push(`${what} ${currentCall()?.turnId}`)
  const { run } = turn(async function* ({ signal }) {
    note('first')
    signal.addEventListener('abort', () => note('listener'))
    try {
      yield say('a')
      note('second')
      yield say('b')
      await raceAbort(signal, never)
    } finally {
      note('cleanup')
    }
  })
  const finished = run.start()
  await rest()
  run.cut()
  await finished
  expect(currentCall()).toBeNull()
  expect(seen).toEqual(['first 7', 'second 7', 'listener 7', 'cleanup 7'])
  const held = turn(async function* () { try { yield say('x') } finally { note('returned') } }, () => { throw new Error('no') })
  await held.run.start()
  expect(seen.at(-1)).toBe('returned 7')
})

test('a turn that is cut while its callback is called never runs a line of the generator', async () => {
  const ran: string[] = []
  const { run, events } = turn(() => {
    run.cut()
    return (async function* () {
      ran.push('body')
      yield say('x')
    })()
  })
  await run.start()
  expect([ran, events]).toEqual([[], ['cut']])
})

test('an iterator without return() can be cut', async () => {
  const gate = Promise.withResolvers<{ done: boolean; value: unknown }>()
  const { run, events } = turn(() => ({ [Symbol.asyncIterator]: () => ({ next: () => gate.promise }) }))
  const finished = run.start()
  run.cut()
  gate.resolve({ done: false, value: say('late') })
  await finished
  expect([events, logs.lines]).toEqual([['cut'], []])
})

test('what is thrown after a cut and is no Error is an error, except the reason itself', async () => {
  for (const [thrown, level] of [[() => 'aborted text', 'ERROR'], [(t: Turn) => t.signal.reason, 'DEBUG']] as const) {
    const gate = Promise.withResolvers<void>()
    const { run } = turn(async function* (t) {
      await gate.promise
      throw thrown(t)
    })
    const finished = run.start()
    run.cut()
    gate.resolve()
    await finished
    expect(logs.lines.at(-1)!.level).toBe(level)
  }
})

test('race can be taken out of the turn', async () => {
  const { run, events } = turn(async function* ({ race }) { yield say(await race(Promise.resolve('a'))) })
  await run.start()
  expect(events).toEqual(['a', 'done'])
})

describe('raceAbort', () => {
  test('gives what the work gives, and stops listening', async () => {
    const { signal } = new AbortController()
    const listeners = new Map<unknown, string>()
    signal.addEventListener = (type: string, l: unknown) => void listeners.set(l, type)
    signal.removeEventListener = (type: string, l: unknown) => void (listeners.get(l) === type && listeners.delete(l))
    await expect(raceAbort(signal, Promise.resolve(1))).resolves.toBe(1)
    await expect(raceAbort(signal, Promise.reject(new Error('own')))).rejects.toThrow('own')
    expect(listeners.size).toBe(0)
  })

  test('an abort wins over work that finished in the same moment', async () => {
    const controller = new AbortController()
    const raced = raceAbort(controller.signal, Promise.resolve(1))
    controller.abort()
    await expect(raced).rejects.toMatchObject({ name: 'AbortError' })
  })

  test('is an AbortError whatever the reason was, also when aborted already', async () => {
    const reason = new Error('mine')
    await expect(raceAbort(AbortSignal.abort(reason), never)).rejects.toMatchObject({ name: 'AbortError', cause: reason })
    const own = abortError('of the turn')
    await expect(raceAbort(AbortSignal.abort(own), never)).rejects.toBe(own)
  })

  test('forgotten, it does not end the process; nor does work that fails later', async () => {
    const controller = new AbortController()
    void raceAbort(controller.signal, never)
    const work = Promise.withResolvers<void>()
    void raceAbort(controller.signal, work.promise)
    controller.abort()
    work.reject(new Error('late'))
    await rest()
  })
})
