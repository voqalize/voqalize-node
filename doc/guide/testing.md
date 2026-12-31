# Testing

Test a brain in text, without a voice: it is quick, and it costs only what your model costs.

## The conformance kit

It plays Voqalize against your brain over a real WebSocket, in 17 scenarios: the greeting, turns, interruptions, what was heard, an error
in one turn, a wrong token, and so on. From the command line, against a brain that runs:

```sh
npx voqalize conformance --brain-url ws://localhost:8080/brain --private-key test-key.pem
```

Your brain must accept the public half of that key, in `publicKeys`. `npx voqalize conformance --help` lists the options.

Or in your tests, with any test runner. This one is `node:test`:

```ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Brain, SpeechChunk, SpeechEnd, SpeechStart, type Session, type UserMessage } from '@voqalize/agent-sdk'
import { brainServer, generateKeypair, runSuite } from '@voqalize/agent-sdk/conformance'

class Echo extends Brain {
  override greet() {
    return 'Hello.'
  }
  override async *onUserMessage(_session: Session, msg: UserMessage) {
    yield new SpeechStart()
    yield new SpeechChunk(msg.text)
    yield new SpeechEnd()
  }
}

test('the brain behaves as Voqalize expects', async () => {
  const { privatePem, publicPem } = generateKeypair()
  await using server = await brainServer(() => new Echo(), { publicKeys: publicPem, expectAgent: 'agent_conformance' })
  const report = await runSuite(server.url, { privateKeyPem: privatePem })
  assert.ok(report.ok, report.summary())
})
```

**A brain of your own runs 4 of the 17**: the greeting, one turn, several turns, and a wrong token. The others need a brain that knows the kit's
own commands, such as "count slowly". For yours they are skipped, and a skipped scenario proves nothing: test your interruptions and
your screen as the next part shows. The report names what was skipped, and `--fail-on-skip` makes that a failure.

## A test of your own

`ScenarioContext` opens a call, and its driver says what the caller says:

```ts
import assert from 'node:assert/strict'
import { ScenarioContext } from '@voqalize/agent-sdk/conformance'

export async function asksForAPrice(url: string, privateKeyPem: string) {
  await using calls = new ScenarioContext(url, { privateKeyPem })
  const call = await calls.connect()
  await call.startSession()
  const turn = await call.userSays('How much is the linen one?')
  assert.match(turn.text, /129/)
}
```

With a real model the words differ each time: look for the fact, and not for the sentence.

## A brain without its model

For quick tests give the ready-made brains a client that you wrote: an object with the one method that they call, which is
`models.generateContentStream` for `GeminiBrain` and `responses.create` for `OpenAIBrain`.
