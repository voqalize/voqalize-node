/**
 * Hosts a brain for layer 7 (CONTRACT.md, "Layer 7"), as an app would: `attach` on a `node:http`
 * server. `python/brain.py` is the same in Python.
 *
 *     node parity/runners/brain.ts {reference|plain} <public-key.pem>
 *
 * It prints its URL as one line and runs until its input closes.
 */
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { ConformanceBrain } from '../../src/conformance/reference.ts'
import { attach, Brain, SpeechChunk, SpeechEnd, SpeechStart, type Speech } from '../../src/index.ts'

/** The agent that the kits' tokens name. */
const AGENT = 'agent_conformance'

/** Answers every turn in its own words, and does nothing else: no greeting, no other hook. */
class PlainBrain extends Brain {
  override async *onUserMessage(): AsyncGenerator<Speech, void, void> {
    yield new SpeechStart()
    yield new SpeechChunk('Happy to help with that.')
    yield new SpeechEnd()
  }
}

const brains: Record<string, () => Brain> = {
  reference: () => new ConformanceBrain(),
  plain: () => new PlainBrain(),
}
const [kind = '', key = ''] = process.argv.slice(2)
const brain = brains[kind]
if (brain === undefined || key === '') {
  console.error('usage: brain.ts {reference|plain} <public-key.pem>')
  process.exit(2)
}
const server = createServer()
const stop = new AbortController()
attach(server, {
  path: '/', brain, expectAgent: AGENT, publicKeys: readFileSync(key, 'utf8'), signal: stop.signal,
})
server.listen(0, '127.0.0.1', () => {
  console.log(`ws://127.0.0.1:${(server.address() as AddressInfo).port}`)
})
process.stdin.resume().on('end', () => {
  stop.abort()
  // The process ends by itself when nothing is left running: a leak shows as a brain that hangs.
  server.close()
})
