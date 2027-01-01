/**
 * Python's `conformance/test_conformance_suite.py`: the whole kit against known-good brains, over real sockets
 * and in real time. The scenarios mostly wait, so they run side by side.
 *
 * Not here, or in another form:
 * - `test_minted_tokens_mirror_production_claims_with_no_account_parameter`: the claims are in
 *   `connection.test.ts`. That `tenant_id` and `organization_id` are refused does not apply: Node never had
 *   those options, and TypeScript refuses an option that is not there.
 * - `test_full_suite_reports_conformant` runs in the time of the test (`support/kit.ts`). The same over real
 *   sockets is `voqalize conformance --self-test`, below, which leaves out only the question to the brain.
 */
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import {
  brainServer, CATALOG, ConformanceBrain, DirectConnection, generateKeypair, mintVoqalizeToken, runSuite, VoqalizeDriver,
} from '../../src/conformance/index.ts'
import { Brain, SpeechChunk, SpeechEnd, SpeechStart, type Speech } from '../../src/index.ts'
import { voqalize } from '../support/cli.ts'
import { suiteAgainst } from '../support/kit.ts'
import { captureLogs } from '../support/session.ts'

let logs: ReturnType<typeof captureLogs>
beforeAll(() => void (logs = captureLogs()))
afterAll(() => logs.stop())

const { privatePem, publicPem } = generateKeypair()
const verified = { publicKeys: publicPem, expectAgent: 'agent_conformance' }
const reference = () => new ConformanceBrain()
const SLOW = { timeout: 60_000 }

/** Greets and says one fixed line for each turn: what someone has who followed the quickstart. */
class PlainBrain extends Brain {
  override async greet(): Promise<string> {
    return 'Hi, this is the plain brain.'
  }
  override async *onUserMessage(): AsyncGenerator<Speech, void, void> {
    yield new SpeechStart()
    yield new SpeechChunk('One. Two. Three. That is everything I have to say.')
    yield new SpeechEnd()
  }
}

describe.concurrent('over real sockets', SLOW, () => {
  test.each(CATALOG.map(({ name }) => name))('scenario conformant: %s', async (name) => {
    await using server = await brainServer(reference, verified)
    const report = await runSuite(server.url, { privateKeyPem: privatePem, includeReference: true, only: [name] })
    expect(report.results).toHaveLength(1)
    const [result] = report.results
    expect(result!.passed, result!.traceback ?? '').toBe(true)
    expect(result!.skipped).toBe(false)
  })

  test('wire level subset against unverified brain', async () => {
    await using server = await brainServer(reference, { allowUnverified: true })
    const report = await runSuite(server.url, { privateKeyPem: null, includeReference: false, includeAuth: false })
    expect(report.ok, report.summary()).toBe(true)
    expect(report.passed).toBe(3)
    expect(report.passed + report.skipped).toBe(CATALOG.length)
    expect(report.summary()).toContain('CONFORMANT on what ran')
  })

  test('ordinary brain is conformant on what ran', async () => {
    await using server = await brainServer(() => new PlainBrain(), verified)
    const report = await runSuite(server.url, { privateKeyPem: privatePem })
    expect(report.ok, report.summary()).toBe(true)
    expect(report.passed).toBe(4)
    expect(report.passed + report.skipped).toBe(CATALOG.length)
    expect(report.results.every(({ skipped, skipReason }) => !skipped || skipReason)).toBe(true)
    expect(report.summary()).toContain('CONFORMANT on what ran')
  })

  test('wrong key is rejected directly', async () => {
    await using server = await brainServer(reference, verified)
    const sessionId = 'conf-wrongkey'
    const token = mintVoqalizeToken({ privateKeyPem: generateKeypair().privatePem, sessionId, agentId: 'a' })
    const driver = new VoqalizeDriver(new DirectConnection(server.url, sessionId, { token }), { sessionId })
    await driver.open()
    expect(await driver.waitClosed({ timeoutMs: 3_000 })).toBe(4000)
    await driver.close()
  })

  test('voqalize conformance --self-test', async () => {
    const { code, stdout, stderr } = await voqalize('conformance', '--self-test', '--fail-on-skip')
    expect([code, stderr]).toEqual([0, ''])
    expect(stdout).toMatch(/\n {2}17 passed, 0 failed — CONFORMANT\n$/)
  })
})

test('full suite reports conformant', async () => {
  const { report } = await suiteAgainst({})
  expect(report.ok, report.summary()).toBe(true)
  // Nothing was said about the reference brain's words, so the run asked, and left nothing out.
  expect(report).toMatchObject({ failed: 0, skipped: 0, passed: CATALOG.length })
  expect(report.summary().endsWith(' — CONFORMANT')).toBe(true)
})
