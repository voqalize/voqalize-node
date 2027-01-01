/** Your brain in your own tests: whether it behaves as Voqalize expects. Any test runner can do this. */
import { expect, test } from 'vitest'
import { brainServer, generateKeypair, runSuite } from '../../src/conformance/index.ts'
import { Brain, SpeechChunk, SpeechEnd, SpeechStart, type Session, type Speaking, type UserMessage } from '../../src/index.ts'

class MyBrain extends Brain {
  override greet() { return 'Hi, how can I help?' }

  override async *onUserMessage(_session: Session, msg: UserMessage): Speaking {
    yield new SpeechStart()
    yield new SpeechChunk(`You said ${msg.text}.`)
    yield new SpeechEnd()
  }
}

test('my brain behaves as Voqalize expects', { timeout: 30_000 }, async () => {
  const { privatePem, publicPem } = generateKeypair()
  await using server = await brainServer(() => new MyBrain(), { publicKeys: publicPem, expectAgent: 'my-agent' })
  const report = await runSuite(server.url, { privateKeyPem: privatePem, agentId: 'my-agent' })
  expect(report.ok, report.summary()).toBe(true)
})
