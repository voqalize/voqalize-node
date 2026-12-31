/**
 * How many items and characters `run` goes through in the methods that copy or search a whole list: a spread, `for of`,
 * `slice`, `concat`, `includes`, `indexOf`, `reverse` and `join`. A count and not a time, so that it is the same on every machine.
 */
export function workOf(run: () => unknown): number {
  let work = 0
  const real = { ...Object.getOwnPropertyDescriptors(Array.prototype) } as unknown as Record<PropertyKey, PropertyDescriptor>
  const names = [Symbol.iterator, 'slice', 'concat', 'includes', 'indexOf', 'reverse', 'join'] as const
  for (const name of names) {
    const method = real[name]!.value as (...args: unknown[]) => unknown
    Object.defineProperty(Array.prototype, name, {
      ...real[name],
      value(this: unknown[], ...args: unknown[]) {
        const result = Reflect.apply(method, this, args)
        work += name === 'join' ? (result as string).length : this.length
        return result
      },
    })
  }
  try {
    run()
  } finally {
    for (const name of names) Object.defineProperty(Array.prototype, name, real[name]!)
  }
  return work
}
