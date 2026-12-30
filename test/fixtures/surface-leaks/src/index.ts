/** Every export here lets out a type nobody can name. The lister must report each one. */
interface Secret {
  readonly id: string
}
type SecretAlias = { readonly a: number } | string
/** @internal */
export interface Internal {
  readonly id: string
}

export function takes(_secret: Secret): void {}
export function returnsInferred() {
  const secret: Secret = { id: 'x' }
  return { list: [secret] }
}
export class Holder<T extends Secret> {
  field: T | undefined
  readonly alias: SecretAlias = 'x'
  protected method(): Promise<Internal> {
    return Promise.resolve({ id: '' })
  }
  // Not public, so not leaks.
  private readonly fine: Secret = { id: '' }
  /** @internal */
  alsoFine(): Secret {
    return this.fine
  }
}
export type Built = Partial<Secret>
export const constant: ReadonlyMap<string, Secret> = new Map()
export interface Finder {
  (key: string): Secret
}
export { Hidden } from './hidden.ts'
