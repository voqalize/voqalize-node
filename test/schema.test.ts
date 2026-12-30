import type { StandardJSONSchemaV1, StandardSchemaV1 } from '@standard-schema/spec'
import { expect, test } from 'vitest'
import { z } from 'zod'
import type { Schema } from '../src/schema.ts'

type Same<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
/** One object type of an intersection, all the way down to functions. */
type Flat<T> = T extends (...args: never[]) => unknown ? T : { [K in keyof T]: Flat<T[K]> }
type Standard<Input, Output> = (StandardSchemaV1<Input, Output> & StandardJSONSchemaV1<Input, Output>)['~standard']
type Ours = Schema<{ a: string }, { a: number }>['~standard']
type Theirs = Standard<{ a: string }, { a: number }>

// The package publishes its own copy of the two interfaces, so that it needs no third dependency. If
// the standard changes, one of these lines stops compiling.
const oursFitsTheirs = (schema: Ours): Theirs => schema
const theirsFitsOurs = (schema: Theirs): Ours => schema
const sameKeys: Same<keyof Ours, keyof Theirs> = true
const sameTypes: Same<Flat<NonNullable<Ours['types']>>, Flat<NonNullable<Theirs['types']>>> = true
const sameResult: Same<Awaited<ReturnType<Ours['validate']>>['issues'], Awaited<ReturnType<Theirs['validate']>>['issues']> = true

test('a zod schema is a Schema, with its types', () => {
  const schema: Schema<{ a?: string | undefined }, { a: string }> = z.object({ a: z.string().default('b') })
  expect(schema['~standard'].validate({})).toEqual({ value: { a: 'b' } })
  expect(schema['~standard'].jsonSchema.input({ target: 'draft-2020-12' })).toMatchObject({ type: 'object' })
  expect([oursFitsTheirs, theirsFitsOurs, sameKeys, sameTypes, sameResult]).toHaveLength(5)
})
