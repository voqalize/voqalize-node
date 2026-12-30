import { notImplemented } from '../internal/not-implemented.ts'
import type {
  ConfigureRequest,
  ErrorFrame,
  Frame,
  RTVIFrame,
  SpeechCancelFrame,
  TurnStepFrame,
} from '../wire/frames.ts'
import type { Capability, ErrorCode, RTVIType } from '../wire/vocabulary.ts'
import type { DirectConnection } from './connection.ts'

/** The turn of the brain's opening line. */
export const GREETING_TURN = 1

/** One message from the brain, and when it came. */
export interface Recorded {
  readonly frame: Frame
  /** When it came, in milliseconds since the driver was opened. */
  readonly atMs: number
}

/** One piece of speech as the driver saw it. */
export class SpeechObs {
  readonly speechId: number
  /** When it began, in milliseconds since the driver was opened. */
  readonly startedMs: number
  /** Whether it is over. */
  ended: boolean
  /** When it ended, or null. */
  endedMs: number | null
  /** Its chunks. */
  readonly texts: string[]
  /** When each chunk came. */
  readonly textTimesMs: number[]
  /** Whether the brain took it back. */
  cancelled: boolean

  constructor(fields: {
    readonly speechId: number
    readonly startedMs: number
    readonly ended?: boolean | undefined
    readonly endedMs?: number | null | undefined
    readonly texts?: string[] | undefined
    readonly textTimesMs?: number[] | undefined
    readonly cancelled?: boolean | undefined
  }) {
    this.speechId = fields.speechId
    this.startedMs = fields.startedMs
    this.ended = fields.ended ?? false
    this.endedMs = fields.endedMs ?? null
    this.texts = fields.texts ?? []
    this.textTimesMs = fields.textTimesMs ?? []
    this.cancelled = fields.cancelled ?? false
  }

  /** All of its words. */
  get text(): string {
    return this.texts.join('')
  }

  /** Whether it had any chunk. */
  get spoke(): boolean {
    return this.texts.length > 0
  }
}

/** One turn as the driver saw it so far. */
export class TurnObs {
  readonly turnId: number
  /** Its pieces of speech, in order. */
  readonly units: SpeechObs[]
  /** The ids of those that the driver has told the brain the heard text of. */
  readonly finalized: Set<number>

  constructor(fields: {
    readonly turnId: number
    readonly units?: SpeechObs[] | undefined
    readonly finalized?: Set<number> | undefined
  }) {
    this.turnId = fields.turnId
    this.units = fields.units ?? []
    this.finalized = fields.finalized ?? new Set()
  }

  /** Whether the brain has spoken and ended every piece of speech it began. */
  get completed(): boolean {
    return this.units.length > 0 && this.units.every((unit) => unit.ended)
  }

  /** The piece of speech with this id, or undefined. */
  unit(speechId: number): SpeechObs | undefined {
    return this.units.find((unit) => unit.speechId === speechId)
  }
}

/** One turn that the driver has played. */
export class Turn {
  readonly turnId: number
  /** Its pieces of speech, in order. */
  readonly units: readonly SpeechObs[]
  /** Whether the brain ended every piece of speech it began. */
  readonly completed: boolean
  /** Whether the driver talked over it. */
  readonly interrupted: boolean
  /**
   * What the caller heard of the speech that was cut. Empty when it was cut before any sound, null
   * when nothing was.
   */
  readonly heard: string | null

  constructor(fields: {
    readonly turnId: number
    readonly units: readonly SpeechObs[]
    readonly completed: boolean
    readonly interrupted?: boolean | undefined
    readonly heard?: string | null | undefined
  }) {
    this.turnId = fields.turnId
    this.units = fields.units
    this.completed = fields.completed
    this.interrupted = fields.interrupted ?? false
    this.heard = fields.heard ?? null
  }

  /** Everything that was said, with a space between two pieces of speech. */
  get text(): string {
    return this.units
      .filter((unit) => unit.spoke)
      .map((unit) => unit.text)
      .join(' ')
  }
}

/** The options of `VoqalizeDriver`. */
export interface VoqalizeDriverOptions {
  /** The id of the call. */
  readonly sessionId: string
  /** How long to wait for the brain, 5000 by default. */
  readonly defaultTimeoutMs?: number | undefined
  /** For how long the brain must send nothing to count as done, 250 by default. */
  readonly quietForMs?: number | undefined
}

/**
 * Plays Voqalize's side of one call, so that you can test a brain without a voice.
 *
 * ```ts
 * await using context = new ScenarioContext(url, { privateKeyPem })
 * const driver = await context.connect()
 * await driver.startSession()
 * const turn = await driver.userSays('hi')
 * await driver.endSession()
 * ```
 */
export class VoqalizeDriver {
  readonly sessionId: string
  defaultTimeoutMs: number
  quietForMs: number
  /** Everything the brain sent, in order. */
  readonly log: Recorded[]
  /** The brain's messages to the app. */
  readonly rtvi: RTVIFrame[]
  /** The brain's actions, as `{ command, payload }`. */
  readonly uiCommands: Record<string, unknown>[]
  /** The errors that the brain reported. */
  readonly errors: ErrorFrame[]
  /** The brain's requests for other settings. */
  readonly requests: ConfigureRequest[]
  /** Requests to refuse: the reason, by the request's name, such as `'configure'`. */
  readonly reject: Map<string, string>
  /** The kind of each refusal, by the request's name. */
  readonly rejectCodes: Map<string, ErrorCode>
  /** The names of the requests to leave without an answer. */
  readonly withhold: Set<string>
  /** What this Voqalize can do. Change it before `startSession` to play an older one. */
  readonly capabilities: Set<Capability>
  /** Each time the brain took speech back. */
  readonly cancels: SpeechCancelFrame[]
  /** The steps that the brain reported. */
  readonly steps: TurnStepFrame[]
  /** Chooses what was heard of speech that the brain takes back. All of it by default. */
  heardOnCancel: (unit: SpeechObs) => string
  /** The turns so far, by their id. */
  readonly turns: Map<number, TurnObs>
  /** The code with which the brain closed the connection, or null. */
  readonly closeCode: number | null

  constructor(_connection: DirectConnection, _options: VoqalizeDriverOptions) {
    notImplemented('VoqalizeDriver', 3)
  }

  /** Connects. */
  open(): Promise<void> {
    return notImplemented('VoqalizeDriver.open', 3)
  }

  /** Disconnects, without ending the call first. */
  close(): Promise<void> {
    return notImplemented('VoqalizeDriver.close', 3)
  }

  /** The id for one more turn. */
  nextTurn(): number {
    return notImplemented('VoqalizeDriver.nextTurn', 3)
  }

  /** Starts the call. Returns the brain's opening line, or null when it says nothing in time. */
  startSession(
    _options: {
      /** What your backend passed for the call. */
      readonly init?: Readonly<Record<string, unknown>> | null | undefined
      /** Whether to tell the brain that the line was heard. True by default. */
      readonly finalizeGreeting?: boolean | undefined
      /** How long to wait for it, 3000 by default. */
      readonly greetingTimeoutMs?: number | undefined
      readonly quietForMs?: number | undefined
    } = {},
  ): Promise<Turn | null> {
    return notImplemented('VoqalizeDriver.startSession', 3)
  }

  /** The caller says this. Returns the brain's answer. */
  userSays(
    _text: string,
    _options: {
      readonly timeoutMs?: number | undefined
      /** Whether to tell the brain that the answer was heard. True by default. */
      readonly finalize?: boolean | undefined
      readonly quietForMs?: number | undefined
      /** The language that it was heard in, as a tag. */
      readonly language?: string | undefined
    } = {},
  ): Promise<Turn> {
    return notImplemented('VoqalizeDriver.userSays', 3)
  }

  /** The caller has been silent. Returns what the brain says to that. */
  userIdle(
    _options: {
      /** 1 by default. */
      readonly level?: number | undefined
      /** 30000 by default. */
      readonly idleMs?: number | undefined
      readonly timeoutMs?: number | undefined
      /** Whether to tell the brain that the answer was heard. True by default. */
      readonly finalize?: boolean | undefined
      readonly quietForMs?: number | undefined
    } = {},
  ): Promise<Turn> {
    return notImplemented('VoqalizeDriver.userIdle', 3)
  }

  /** The caller says this, then talks over the answer. */
  bargeIn(
    _text: string,
    _options: {
      /** How long after the first words, 150 by default. */
      readonly speakDelayMs?: number | undefined
      /** Whether to wait until the brain speaks. True by default. */
      readonly waitForSpeech?: boolean | undefined
      /** Whether to wait until the brain has written the whole answer. False by default. */
      readonly waitForComplete?: boolean | undefined
      /** What the caller heard of it. By default, what had come before the interruption. */
      readonly heardPrefix?: string | null | undefined
      /** How many times to interrupt, 1 by default. */
      readonly interrupts?: number | undefined
      readonly timeoutMs?: number | undefined
    } = {},
  ): Promise<Turn> {
    return notImplemented('VoqalizeDriver.bargeIn', 3)
  }

  /** Sends one message from the app. */
  sendRtvi(
    _type: RTVIType,
    _data: unknown = null,
    _options: { readonly id?: string | null | undefined } = {},
  ): Promise<void> {
    return notImplemented('VoqalizeDriver.sendRtvi', 3)
  }

  /** Sends one event from the app, which `AppEvents` reads. */
  sendUiEvent(_event: string, _payload: Readonly<Record<string, unknown>> = {}): Promise<void> {
    return notImplemented('VoqalizeDriver.sendUiEvent', 3)
  }

  /** Sends one message as the app's `sendClientMessage` does. */
  sendClientMessage(_type: string, _data: Readonly<Record<string, unknown>> = {}): Promise<void> {
    return notImplemented('VoqalizeDriver.sendClientMessage', 3)
  }

  /** Waits for the brain's actions, at least `minCount` in all. Returns every one so far. */
  collectUiCommands(
    _options: {
      /** 1 by default. */
      readonly minCount?: number | undefined
      readonly timeoutMs?: number | undefined
    } = {},
  ): Promise<Record<string, unknown>[]> {
    return notImplemented('VoqalizeDriver.collectUiCommands', 3)
  }

  /** Asks the reference brain what it has recorded. A brain of yours does not answer this. */
  dumpConversation(
    _options: { readonly timeoutMs?: number | undefined } = {},
  ): Promise<Record<string, unknown>> {
    return notImplemented('VoqalizeDriver.dumpConversation', 3)
  }

  /** Ends the call and waits for the brain to disconnect. */
  endSession(_options: { readonly timeoutMs?: number | undefined } = {}): Promise<void> {
    return notImplemented('VoqalizeDriver.endSession', 3)
  }

  /** Ends the call at once, as when the caller's connection is lost. */
  sendCancel(_reason: string | null = null): Promise<void> {
    return notImplemented('VoqalizeDriver.sendCancel', 3)
  }

  /** Waits for the brain to disconnect. Returns `closeCode`. */
  waitClosed(_options: { readonly timeoutMs?: number | undefined } = {}): Promise<number | null> {
    return notImplemented('VoqalizeDriver.waitClosed', 3)
  }
}
