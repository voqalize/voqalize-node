import { notImplemented } from './internal/not-implemented.ts'

export interface Options {
  readonly limit: number
  readonly signal?: AbortSignal | undefined
}

export function pick(value: string): string
export function pick(value: number, base?: number): number
export function pick(value: string | number, base = 10): string | number {
  return typeof value === 'string' ? value : value % base
}

export const double = (n: number): number => n * 2

export async function declared<T extends object>(value: T, limit = 5): Promise<T> {
  return notImplemented(`declared ${limit} ${typeof value}`)
}

/** The return type is inferred. */
export function makeOptions(limit: number) {
  return { limit, nested: { limit } }
}
