/**
 * A set that nobody can change. `Object.freeze` does not stop `add` on a `Set`, and what a module exports is
 * shared by every call in the process.
 */
export class ReadOnlySet<T> implements ReadonlySet<T> {
  readonly #items: ReadonlySet<T>

  constructor(items: Iterable<T>) {
    this.#items = new Set(items)
    Object.freeze(this)
  }

  get size(): number { return this.#items.size }
  has(item: T): boolean { return this.#items.has(item) }
  keys(): SetIterator<T> { return this.#items.keys() }
  values(): SetIterator<T> { return this.#items.values() }
  entries(): SetIterator<[T, T]> { return this.#items.entries() }
  [Symbol.iterator](): SetIterator<T> { return this.#items.values() }

  forEach(work: (item: T, same: T, set: ReadonlySet<T>) => void, self?: unknown): void {
    // Not the set inside, which could be changed.
    for (const item of this.#items) Reflect.apply(work, self, [item, item, this])
  }

  union<U>(other: ReadonlySetLike<U>): Set<T | U> { return this.#items.union(other) }
  intersection<U>(other: ReadonlySetLike<U>): Set<T & U> { return this.#items.intersection(other) }
  difference<U>(other: ReadonlySetLike<U>): Set<T> { return this.#items.difference(other) }
  symmetricDifference<U>(other: ReadonlySetLike<U>): Set<T | U> { return this.#items.symmetricDifference(other) }
  isSubsetOf(other: ReadonlySetLike<unknown>): boolean { return this.#items.isSubsetOf(other) }
  isSupersetOf(other: ReadonlySetLike<unknown>): boolean { return this.#items.isSupersetOf(other) }
  isDisjointFrom(other: ReadonlySetLike<unknown>): boolean { return this.#items.isDisjointFrom(other) }
}
