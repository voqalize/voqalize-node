import type { Clock, Timer } from './clock.ts'
import { log } from './logger.ts'

/** How long after a pong the next ping goes out, and how long its pong may take. As in Python. */
export const PING_INTERVAL_MS = 20_000
export const PING_TIMEOUT_MS = 20_000

/** What it needs of a `WebSocket` of `ws`. Written out, because the published types may not name `ws`. */
interface PingSocket {
  readonly readyState: number
  ping(): void
  terminate(): void
  on(event: 'pong', listener: () => void): unknown
  off(event: 'pong', listener: () => void): unknown
  once(event: 'close', listener: () => void): unknown
}

/**
 * Pings an open socket until it closes, and drops it when a ping is not answered: `ws` does neither,
 * and TCP alone does not notice a peer that is gone.
 */
export function keepAlive(ws: PingSocket, clock: Clock): void {
  const OPEN = 1
  let timer: Timer | null = null
  const wait = (): void => {
    timer?.cancel()
    timer = clock.setTimer(ping, PING_INTERVAL_MS)
  }
  const ping = (): void => {
    if (ws.readyState !== OPEN) return // closing, which has a limit of its own
    ws.ping()
    timer = clock.setTimer(() => {
      log.warning('wire: no answer to a ping; dropping the connection')
      ws.terminate()
    }, PING_TIMEOUT_MS)
  }
  ws.on('pong', wait)
  ws.once('close', () => {
    timer?.cancel()
    ws.off('pong', wait)
  })
  wait()
}
