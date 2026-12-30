import { notImplemented } from './internal/not-implemented.ts'
import type { Options } from './functions.ts'

export const kind = Symbol('kind')

/** Not exported from the package: its members are listed where it is a base. */
class Root {
  inherited(): string {
    return 'from the root'
  }
}

export abstract class Base<M, R extends object = object> extends Root {
  readonly type = 'base'
  count = 0
  nickname?: string
  callback: ((value: M) => void) | undefined
  #secret = 1
  private hidden = 2
  /** @internal */
  engine = 3

  constructor(readonlyOptions: Options, size: number = 4) {
    super()
    this.count = size + this.#secret + this.hidden + readonlyOptions.limit
  }

  abstract hook(value: M): R

  protected provider(text: string, times = 2): string {
    return text.repeat(times)
  }

  /** @internal */
  forTests(): void {}

  todo(): Promise<void> {
    notImplemented('Base.todo')
  }

  get tools(): readonly string[] {
    return notImplemented('Base.tools')
  }

  get instruction(): string {
    return this.nickname ?? ''
  }
  set instruction(text: string) {
    this.nickname = text
  }

  *[Symbol.iterator](): Iterator<M> {}

  get [kind](): string {
    return 'base'
  }
}

export class Child extends Base<string> {
  override hook(value: string): { size: number } {
    return { size: value.length }
  }

  override todo(): Promise<void> {
    return Promise.resolve()
  }
}

export class Oops extends RangeError {
  override readonly name = 'Oops'
  readonly code: number
  constructor(code: number, options?: ErrorOptions) {
    super(`oops ${code}`, options)
    this.code = code
  }
}

export class Choice {
  static readonly NONE: Choice = new Choice()
  static only(name: string): Choice {
    return new Choice(name)
  }
  readonly label: string
  private constructor(label = 'none') {
    this.label = label
  }
}
