/**
 * The scripted test brain of layer 3, in Node. The actions, and the log text to the character, are
 * those of CONTRACT.md, "The scripted brain"; `brains/python/scripted.py` is the reference. A
 * change to one is a change to all.
 *
 * Where Node cannot do what Python does:
 * - Python cancels a waiting hook; Node can only tell it. A speaking hook (`message`, `idle`) learns
 *   of a cut from its `turn`. Any other hook has no signal, so at teardown one that waits at a
 *   `gate` or `await_cut` never logs `cut`: it just stays waiting. One that waits for
 *   `cancel_speech` or `configure` does log it, because the SDK ends those waits.
 * - Refused speech reaches the generator as `return()`, not as an exception, so `closed` is
 *   logged from `finally`.
 */
import { z } from 'zod'
import { JsonNumber, JsonObject, stringifyJson, toPlain, type Json } from '../lossless.ts'
import type {
  AppEvents,
  Brain,
  Capability,
  Config,
  ErrorSignal,
  Finalize,
  RTVIMessage,
  RTVIType,
  Sdk,
  Session,
  Speaking,
  Speech,
  Turn,
  TurnStep,
  UserIdle,
  UserMessage,
} from './sdk.ts'

/** Every action this brain knows. A case that names another one cannot run. */
export const ACTIONS: ReadonlySet<string> = new Set([
  'start',
  'chunk',
  'end',
  'say',
  'raise',
  'gate',
  'await_cut',
  'cancel_speech',
  'send_rtvi',
  'dispatch',
  'end_session',
  'return',
  'configure',
  'report_step',
  'parse_app_event',
])

// ─── Log text ─────────────────────────────────────────────────────────────────

/** Compact JSON with sorted keys, as the contract wants it in the log. */
const jtext = (value: unknown): string => stringifyJson(value, { sortKeys: true })

const nameOf = (error: unknown): string => (error instanceof Error ? error.name : '')

/** `!<Kind>: <message>`. */
export function errorText(error: unknown): string {
  const name = nameOf(error)
  let kind = 'error'
  if (name === 'Unsupported' || name === 'WireError' || name === 'ConfigError') kind = name
  else if (name === 'TimeoutError') kind = 'Timeout'
  else if (name === 'RequestRejected') {
    kind = `RequestRejected(code=${jtext((error as { code?: unknown }).code ?? null)})`
  }
  return `!${kind}: ${error instanceof Error ? error.message : String(error)}`
}

const finalizeText = (fin: Finalize): string =>
  `heard=${jtext(fin.heard)} generated=${jtext(fin.generated)} interrupted=${jtext(fin.interrupted)}`

// ─── Reading a script ─────────────────────────────────────────────────────────

/** One `{"do": …}` of a script. */
class Action {
  readonly fields: JsonObject
  readonly do: string
  constructor(json: Json) {
    if (!(json instanceof JsonObject)) throw new TypeError(`an action must be an object, got ${stringifyJson(json)}`)
    this.fields = json
    this.do = this.text('do', '')
  }
  get(key: string): Json {
    return this.fields.get(key) ?? null
  }
  text(key: string, otherwise: string): string {
    const value = this.get(key)
    if (value === null) return otherwise
    if (typeof value !== 'string') throw new TypeError(`action field ${key} must be text`)
    return value
  }
  number(key: string): number | undefined {
    const value = this.get(key)
    return value instanceof JsonNumber ? Number(value.source) : undefined
  }
  object(key: string): JsonObject {
    const value = this.get(key)
    if (!(value instanceof JsonObject)) throw new TypeError(`action field ${key} must be an object`)
    return value
  }
}

/** Python's field names to the SDK's. Only for the SDK's own fields, never for a customer's payload. */
export const camel = (name: string): string => name.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())

export function camelKeys(fields: JsonObject): Record<string, unknown> {
  return Object.fromEntries(fields.entries.map(([key, value]) => [camel(key), toPlain(value)]))
}

/** The names of the actions in a script that this brain does not have. */
export function unknownActions(script: Json): string[] {
  const out = new Set<string>()
  if (script instanceof JsonObject) {
    for (const [, table] of script.entries) {
      if (!(table instanceof JsonObject)) continue
      for (const [, actions] of table.entries) {
        for (const action of Array.isArray(actions) ? actions : []) {
          const name = new Action(action).do
          if (!ACTIONS.has(name)) out.add(name)
        }
      }
    }
  }
  return [...out]
}

// ─── Gates ────────────────────────────────────────────────────────────────────

/** Named one-shot gates: a hook waits at one, a step of the case opens it. */
export class Gates {
  #gates = new Map<string, PromiseWithResolvers<void>>()
  #get(name: string): PromiseWithResolvers<void> {
    let gate = this.#gates.get(name)
    if (gate === undefined) this.#gates.set(name, (gate = Promise.withResolvers<void>()))
    return gate
  }
  open(name: string): void {
    this.#get(name).resolve()
  }
  wait(name: string): Promise<void> {
    return this.#get(name).promise
  }
}

// ─── The brain ────────────────────────────────────────────────────────────────

type PageEvent =
  | { event: 'quantity_set'; payload: { item_id: string; quantity: number } }
  | { event: 'item_gone'; payload: { item_id: string } }

/**
 * A brain that does what `script` (a case's `brain`) says. `log` receives every entry.
 */
export function scriptedBrain(sdk: Sdk, script: Json, log: (entry: string) => void, gates: Gates): Brain {
  // The fixtures every case shares. Strict, because Python's actions and events refuse unknown fields.
  const ShowItem = sdk.defineAction(
    'show_item',
    z.strictObject({ item_id: z.string(), qty: z.int(), note: z.string().nullable().default(null) }),
  )
  const events: AppEvents<PageEvent> = new sdk.AppEvents<PageEvent>(
    sdk.defineEvent('quantity_set', z.strictObject({ item_id: z.string(), quantity: z.int() })),
    sdk.defineEvent('item_gone', z.strictObject({ item_id: z.string() })),
  )

  const actionsFor = (hook: string, key: string): Action[] => {
    const table = script instanceof JsonObject ? script.get(hook) : undefined
    if (!(table instanceof JsonObject)) return []
    const actions = table.get(key) ?? table.get('*') ?? []
    return Array.isArray(actions) ? actions.map((a) => new Action(a)) : []
  }
  const say = (stream: string, text: string): void => log(`[${stream}] ${text}`)

  class ScriptedBrain extends sdk.Brain {
    #lastId: number | null = null

    /** One action that is not speech. Returns a greeting for `return`. */
    async #do(session: Session, stream: string, a: Action, turn: Turn | null, msg: RTVIMessage | null): Promise<string | null> {
      /** Waits for `work`, or for the cut of the turn this runs in. */
      const wait = <T>(work: Promise<T>): Promise<T> => (turn === null ? work : turn.race(work))
      /** Whether `error` says that the wait was ended, not that the work failed. */
      const cut = (error: unknown): boolean => turn?.signal.aborted === true || nameOf(error) === 'AbortError'

      switch (a.do) {
        case 'raise':
          throw new Error(a.text('message', 'boom'))
        case 'gate':
          await wait(gates.wait(a.text('name', '')))
          break
        case 'await_cut':
          await wait(new Promise<never>(() => {}))
          break
        case 'cancel_speech': {
          const id = a.number('id') ?? this.#lastId
          let result: string
          try {
            result = `-> ${finalizeText(await wait(session.cancelSpeech(id)))}`
          } catch (error) {
            if (cut(error)) throw error
            result = errorText(error)
          }
          say(stream, `cancel_speech ${id} ${result}`)
          break
        }
        case 'send_rtvi': {
          const id = a.get('id')
          try {
            session.sendRtvi(a.text('type', '') as RTVIType, toPlain(a.get('data')), id === null ? {} : { id: a.text('id', '') })
          } catch (error) {
            say(stream, `send_rtvi ${errorText(error)}`)
          }
          break
        }
        case 'dispatch':
          session.dispatch(ShowItem(toPlain(a.object('action')) as { item_id: string; qty: number }))
          break
        case 'end_session':
          session.end(a.text('reason', '') || 'agent_ended')
          break
        case 'return':
          return a.text('text', '')
        case 'configure': {
          let result = '-> accepted'
          try {
            const sections = a.object('config').entries.map(([name, value]) => [name, camelKeys(value as JsonObject)])
            await wait(session.configure(Object.fromEntries(sections) as Config))
          } catch (error) {
            if (cut(error)) throw error
            result = errorText(error)
          }
          say(stream, `configure ${result}`)
          break
        }
        case 'report_step':
          try {
            const step = camelKeys(a.object('step')) as unknown as TurnStep
            const turnId = a.number('turn_id')
            session.reportStep(step, turnId === undefined ? {} : { turnId })
          } catch (error) {
            say(stream, `report_step ${errorText(error)}`)
          }
          break
        case 'parse_app_event': {
          const event = msg === null ? null : events.parse(msg)
          say(stream, event === null ? 'app_event none' : `app_event ${event.event} ${jtext(event.payload)}`)
          break
        }
        default:
          throw new Error(`the scripted brain cannot ${JSON.stringify(a.do)} here`)
      }
      return null
    }

    /** A hook that cannot speak: runs its actions, logs a wait that was ended. */
    async #run(session: Session, stream: string, actions: Action[], msg: RTVIMessage | null = null): Promise<string | null> {
      let result: string | null = null
      try {
        for (const a of actions) result = await this.#do(session, stream, a, null, msg)
      } catch (error) {
        if (nameOf(error) === 'AbortError') say(stream, 'cut')
        throw error
      }
      return result
    }

    /**
     * A speaking hook. `called` is logged when its body starts running, so a turn the SDK closes
     * before driving it logs nothing.
     */
    async *#speak(session: Session, stream: string, called: string, actions: Action[], turn: Turn): AsyncGenerator<Speech, void> {
      const lastId = (start: { speechId: number | null }): void => {
        this.#lastId = start.speechId
        say(stream, `start -> ${start.speechId}`)
      }
      say(stream, called)
      let finished = false
      try {
        for (const a of actions) {
          if (a.do === 'start' || a.do === 'say') {
            const start = new sdk.SpeechStart()
            yield start
            lastId(start)
          }
          if (a.do === 'chunk' || a.do === 'say') yield new sdk.SpeechChunk(a.text('text', ''))
          if (a.do === 'end' || a.do === 'say') yield new sdk.SpeechEnd()
          if (!['start', 'chunk', 'end', 'say'].includes(a.do)) await this.#do(session, stream, a, turn, null)
        }
        finished = true
      } catch (error) {
        finished = true
        if (turn.signal.aborted) say(stream, 'cut')
        throw error
      } finally {
        // return() was called on us at a yield: the turn is over, or the SDK refused what we said.
        if (!finished) say(stream, turn.signal.aborted ? 'cut' : 'closed')
      }
    }

    // ─── Hooks ──────────────────────────────────────────────────────────────

    override async onSessionStart(session: Session): Promise<void> {
      const init = stringifyJson(session.init, { separators: [', ', ': '], ascii: true })
      const capabilities: Capability[] = [...session.capabilities].sort()
      say('session_start', `called init=${init} capabilities=${jtext(capabilities)}`)
      await this.#run(session, 'session_start', actionsFor('session_start', '*'))
    }

    override async greet(session: Session): Promise<string | null> {
      say('greet', 'called')
      return (await this.#run(session, 'greet', actionsFor('greet', '*'))) || null
    }

    override onUserMessage(session: Session, msg: UserMessage, turn: Turn): Speaking {
      const called = `called language=${jtext(msg.language)}`
      return this.#speak(session, `message ${msg.text}`, called, actionsFor('message', msg.text), turn)
    }

    override onUserIdle(session: Session, idle: UserIdle, turn: Turn): Speaking {
      const actions = actionsFor('idle', String(idle.level))
      return this.#speak(session, `idle ${idle.level}`, `called idle_ms=${idle.idleMs}`, actions, turn)
    }

    override async onRtvi(session: Session, msg: RTVIMessage): Promise<void> {
      const key = msg.id ?? '-'
      say(`rtvi ${key}`, `called type=${msg.type} data=${jtext(msg.data)}`)
      await this.#run(session, `rtvi ${key}`, actionsFor('rtvi', key), msg)
    }

    override async onFinalize(session: Session, fin: Finalize): Promise<void> {
      say(`finalize ${fin.speechId}`, `called ${finalizeText(fin)}`)
      await this.#run(session, `finalize ${fin.speechId}`, actionsFor('finalize', String(fin.speechId)))
    }

    override async onError(session: Session, error: ErrorSignal): Promise<void> {
      say(`error ${error.code}`, `called fatal=${jtext(error.fatal)} message=${jtext(error.message)}`)
      await this.#run(session, `error ${error.code}`, actionsFor('error', error.code))
    }

    override async onSessionEnd(session: Session): Promise<void> {
      say('session_end', 'called')
      await this.#run(session, 'session_end', actionsFor('session_end', '*'))
    }
  }

  return new ScriptedBrain()
}
