/**
 * The objects behind the interfaces of `spec.ts` that hold more than data. `loadSpec` and `loadKit`
 * check the document first and make these from it. Not exported.
 */
import { notImplemented } from '../internal/not-implemented.ts'
import type { Move, MoveSet } from './moves.ts'
import type { MoveClass } from './policy.ts'
import type {
  ArgSpec,
  EventSpec,
  FieldSpec,
  ItemSpec,
  KitUse,
  MoveSpec,
  PluginSpec,
  Scalar,
  SliceSpec,
  StageSpec,
  Value,
} from './spec.ts'

export class ArgSpecModel implements ArgSpec {
  readonly name!: string
  readonly type!: Scalar | 'array'
  readonly items!: ItemSpec | null
  readonly enum!: readonly string[] | null
  readonly optional!: boolean
  readonly default!: Value
  readonly doc!: string

  constructor(fields: Omit<ArgSpec, 'required'>) {
    Object.assign(this, fields)
  }

  get required(): boolean {
    return notImplemented('ArgSpec.required', 2)
  }
}

export class FieldSpecModel implements FieldSpec {
  readonly name!: string
  readonly type!: Scalar | 'array' | 'object'
  readonly items!: ItemSpec | null
  readonly fields!: readonly FieldSpec[] | null
  readonly enum!: readonly string[] | null
  readonly optional!: boolean
  readonly private!: boolean
  readonly doc!: string

  constructor(fields: Omit<FieldSpec, 'sayable'>) {
    Object.assign(this, fields)
  }

  get sayable(): boolean {
    return notImplemented('FieldSpec.sayable', 2)
  }
}

export class MoveSpecModel implements MoveSpec {
  readonly id!: string
  readonly verb!: string | null
  readonly class!: MoveClass
  readonly args!: readonly ArgSpec[]
  readonly say!: string
  readonly claims!: readonly string[]
  readonly objects!: readonly string[]
  readonly doc!: string
  readonly notes!: readonly string[]

  constructor(fields: Omit<MoveSpec, 'move'>) {
    Object.assign(this, fields)
  }

  move(): Move {
    return notImplemented('MoveSpec.move', 2)
  }
}

export class StageSpecModel implements StageSpec {
  readonly $schema!: string | null
  readonly stage!: 1
  readonly id!: string
  readonly languages!: readonly string[]
  readonly kits!: readonly KitUse[]
  readonly moves!: readonly MoveSpec[]
  readonly slices!: readonly SliceSpec[]
  readonly events!: readonly EventSpec[]
  readonly plugins!: readonly PluginSpec[]

  constructor(
    fields: Omit<
      StageSpec,
      'get' | 'slice' | 'event' | 'moveSet' | 'promptLines' | 'canonical' | 'sha256'
    >,
  ) {
    Object.assign(this, fields)
  }

  get(_id: string): MoveSpec | undefined {
    return notImplemented('StageSpec.get', 2)
  }

  slice(_id: string): SliceSpec | undefined {
    return notImplemented('StageSpec.slice', 2)
  }

  event(_id: string): EventSpec | undefined {
    return notImplemented('StageSpec.event', 2)
  }

  moveSet(): MoveSet {
    return notImplemented('StageSpec.moveSet', 2)
  }

  promptLines(): readonly string[] {
    return notImplemented('StageSpec.promptLines', 2)
  }

  canonical(): string {
    return notImplemented('StageSpec.canonical', 2)
  }

  get sha256(): string {
    return notImplemented('StageSpec.sha256', 2)
  }
}
