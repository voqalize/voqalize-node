/**
 * One open socket, as the session loop sees it: a `ws` WebSocket and a `Channel` behind one
 * interface. `hosting/connection.ts` makes them; the fakes of the tests implement it directly.
 */
export interface Connection {
  /**
   * Starts to deliver. The caller calls it before any `await`, so that no message is lost. A text
   * message arrives as null: it is logged and skipped. `closed` is called once, also when the
   * connection was closed already or `recv` failed. Neither is called before `open` returns.
   */
  open(handlers: { message(payload: Uint8Array | null): void; closed(): void }): void
  /**
   * Bytes handed over and not yet sent. A `Channel` cannot say, and takes one message at a time: it is
   * `Infinity` while a `send` has not returned, and 0 otherwise.
   */
  readonly bufferedAmount: number
  /** Resolves when the bytes have left (`ws` calls back) or the channel took them. Rejects when the socket is gone. */
  send(payload: Uint8Array): Promise<void>
  /** Starts the closing handshake. Does nothing on a `Channel`: its owner closes it. */
  close(code: number, reason: string): void
  /** Drops the socket at once: a peer that stopped reading must not hold the session open. */
  terminate(): void
}
