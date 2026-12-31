/** The signal of a turn, as the brain gets it. */
import { log } from './logger.ts'

type Listener = ((this: unknown, event: Event) => unknown) | { handleEvent(event: Event): unknown }

/**
 * Guards the listeners of `signal`, and gives it back: a listener that throws, or whose promise
 * rejects, is logged. An `EventTarget` would throw that error again on the next tick, where it ends
 * the process and every other call in it. The signal stays the `AbortSignal` that Node made, which
 * `fetch` and `AbortSignal.any` insist on: only its own `addEventListener`, `removeEventListener`
 * and `onabort` are put in front of the inherited ones. A signal derived from it is not guarded.
 */
export function guarded(signal: AbortSignal): AbortSignal {
  // One wrapper for each listener, so that Node still sees the same one twice, and can remove it.
  const wrappers = new WeakMap<object, (event: Event) => void>()
  const wrap = (listener: unknown): unknown => {
    if (typeof listener !== 'function' && (typeof listener !== 'object' || listener === null)) return listener
    let wrapper = wrappers.get(listener)
    if (wrapper === undefined) {
      wrapper = (event) => callListener(signal, listener as Listener, event)
      wrappers.set(listener, wrapper)
      // Node removes a listener that had the option `signal` by calling us with what it holds.
      wrappers.set(wrapper, wrapper)
    }
    return wrapper
  }
  const { addEventListener, removeEventListener } = signal
  let onabort: unknown = null
  const own = (value: unknown): PropertyDescriptor => ({ value, configurable: true, writable: true })
  Object.defineProperties(signal, {
    // The options go through as they are: Node's own helpers put a symbol in them.
    addEventListener: own((type: string, listener: unknown, ...options: []) =>
      addEventListener.call(signal, type, wrap(listener) as EventListener, ...options)),
    removeEventListener: own((type: string, listener: unknown, ...options: []) =>
      removeEventListener.call(signal, type, wrap(listener) as EventListener, ...options)),
    onabort: {
      configurable: true,
      get: () => onabort,
      set(listener: unknown) {
        onabort = typeof listener === 'function' ? listener : null
        // A wrapper of its own: the same function may also be given to addEventListener.
        const wrapper = onabort === null ? null : (event: Event) => callListener(signal, listener as Listener, event)
        Reflect.set(AbortSignal.prototype, 'onabort', wrapper, signal)
      },
    },
  })
  return signal
}

function callListener(signal: AbortSignal, listener: Listener, event: Event): void {
  const failed = (error: unknown): void => log.error('brain: a listener of turn.signal failed', error)
  try {
    const result = typeof listener === 'function' ? listener.call(signal, event) : listener.handleEvent(event)
    if (typeof (result as Partial<PromiseLike<unknown>> | null | undefined)?.then === 'function') {
      Promise.resolve(result).catch(failed)
    }
  } catch (error) {
    failed(error)
  }
}
