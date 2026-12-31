/**
 * The schemas of the messages that a page sends, written by hand: the SDK has no schema library of its own.
 * They are strict, as every app event is: `'5'` is not 5. A name on the wire such as `call_ref` is `callRef` in
 * the value.
 */
import type { JsonSchema } from '../internal/standard-schema.ts'
import type { Schema } from '../schema.ts'

type Path = readonly (string | number)[]
interface Issue {
  readonly message: string
  readonly path: Path
}

/** One value: what its JSON Schema is, and how it is read. `read` tells `issues` when it does not fit. */
export interface Reader<T> {
  readonly schema: JsonSchema
  readonly read: (value: unknown, path: Path, issues: Issue[]) => T
  /** What it is when it was left out. A field without this must be there. */
  readonly missing?: () => T
}

type Camel<Name> = Name extends `${infer First}_${infer Rest}` ? `${First}${Capitalize<Camel<Rest>>}` : Name
type Fields = Readonly<Record<string, Reader<unknown>>>
type Read<F extends Fields> = { readonly [Name in keyof F as Camel<Name>]: F[Name] extends Reader<infer T> ? T : never }

const camel = (name: string): string => name.replace(/_(.)/g, (_, letter: string) => letter.toUpperCase())

/** A value that is taken as it is when `fits` says so. */
function plain<T>(schema: JsonSchema, fits: (value: unknown) => boolean): Reader<T> {
  return {
    schema,
    read(value, path, issues) {
      if (!fits(value)) issues.push({ message: 'is not what the message has here', path })
      return value as T
    },
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export const text: Reader<string> = plain({ type: 'string' }, (value) => typeof value === 'string')
export const yesOrNo: Reader<boolean> = plain({ type: 'boolean' }, (value) => typeof value === 'boolean')
/** An object with anything in it. */
export const record: Reader<Readonly<Record<string, unknown>>> = plain({ type: 'object', additionalProperties: true }, isRecord)

const anInteger = plain<number>({ type: 'integer' }, (value) => Number.isSafeInteger(value))
/** A whole number. Of `-0.0` Python makes 0. */
export const integer: Reader<number> = { ...anInteger, read: (...args) => anInteger.read(...args) + 0 }

export const oneOf = <const T extends string>(...words: readonly T[]): Reader<T> =>
  plain({ type: 'string', enum: words }, (value) => (words as readonly unknown[]).includes(value))

export const orNull = <T>({ schema, read }: Reader<T>): Reader<T | null> => ({
  schema: { anyOf: [schema, { type: 'null' }] },
  read: (value, path, issues) => (value === null ? null : read(value, path, issues)),
  missing: () => null,
})

export const listOf = <T>({ schema, read }: Reader<T>): Reader<readonly T[]> => ({
  schema: { type: 'array', items: schema },
  read(value, path, issues) {
    if (Array.isArray(value)) return value.map((item, i) => read(item, [...path, i], issues))
    issues.push({ message: 'is not a list', path })
    return []
  },
})

/** The same, but it may be left out. */
export const byDefault = <T>(reader: Reader<T>, missing: () => NoInfer<T>): Reader<T> => ({ ...reader, missing })

/** An object with these fields and no other. */
export function object<const F extends Fields>(fields: F): Reader<Read<F>> {
  const entries = Object.entries(fields)
  return {
    schema: {
      type: 'object',
      properties: Object.fromEntries(entries.map(([name, { schema, missing }]) =>
        [name, missing === undefined ? schema : { ...schema, default: missing() }])),
      required: entries.filter(([, { missing }]) => missing === undefined).map(([name]) => name),
      additionalProperties: false,
    },
    read(value, path, issues) {
      const out: Record<string, unknown> = {}
      if (!isRecord(value)) issues.push({ message: 'is not an object', path })
      else {
        for (const [name, { read, missing }] of entries) {
          if (Object.hasOwn(value, name)) out[camel(name)] = read(value[name], [...path, name], issues)
          else if (missing !== undefined) out[camel(name)] = missing()
          else issues.push({ message: 'is missing', path: [...path, name] })
        }
        for (const name of Object.keys(value)) {
          if (!Object.hasOwn(fields, name)) issues.push({ message: 'is not a field of this message', path: [...path, name] })
        }
      }
      return out as Read<F>
    },
  }
}

/** A schema for `defineEvent`. `make` turns what was read into the value that the brain gets. */
export function schemaOf<T, Output>({ schema, read }: Reader<T>, make: (value: T) => Output): Schema<unknown, Output> {
  // A new one each time: who asks may change it.
  const jsonSchema = (): Record<string, unknown> => structuredClone(schema) as Record<string, unknown>
  return {
    '~standard': {
      version: 1,
      vendor: 'voqalize',
      validate(value) {
        const issues: Issue[] = []
        const got = read(value, [], issues)
        return issues.length > 0 ? { issues } : { value: make(got) }
      },
      jsonSchema: { input: jsonSchema, output: jsonSchema },
    },
  }
}
