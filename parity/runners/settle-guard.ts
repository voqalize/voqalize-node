/**
 * Stops the runner when a case never lets go of the thread (`while (true)`, or a promise chain that
 * feeds itself). Nothing on the blocked thread can notice that, so a second thread watches a counter
 * the main thread moves twice a second. It names the case and ends the process: no results file is
 * written, which the judge reports as an error.
 */
import { Worker } from 'node:worker_threads'

export interface Guard {
  /** Names what is running now, for the message. */
  enter(what: string): void
  stop(): Promise<void>
}

const WATCHER = `
const { workerData, parentPort } = require('node:worker_threads')
const { writeSync } = require('node:fs')
const beats = new Int32Array(workerData.beats)
let what = 'start-up', seen = -1, since = Date.now()
parentPort.on('message', (m) => { what = m; since = Date.now() })
setInterval(() => {
  const now = Atomics.load(beats, 0)
  if (now !== seen) { seen = now; since = Date.now(); return }
  if (Date.now() - since < workerData.limitMs) return
  writeSync(2, what + ': the event loop has been blocked for ' + workerData.limitMs / 1000 + ' s; stopping. No results were written.\\n')
  process.kill(process.pid, 'SIGKILL')
}, 200)
`

export function startGuard(limitMs = 30_000): Guard {
  const beats = new SharedArrayBuffer(4)
  const count = new Int32Array(beats)
  const timer = setInterval(() => void Atomics.add(count, 0, 1), 500)
  timer.unref()
  const worker = new Worker(WATCHER, { eval: true, execArgv: [], workerData: { beats, limitMs } })
  worker.unref()
  return {
    enter: (what) => worker.postMessage(what),
    stop: async () => {
      clearInterval(timer)
      await worker.terminate()
    },
  }
}
