/**
 * Port of `unit/test_gemini_heard_truth.py`: what `appendToContext` adds is no unit of the model, so nothing that
 * the caller did or did not hear touches it.
 */
import { expect, test } from 'vitest'
import { Finalize } from '../../src/index.ts'
import { ask, askInTurn, calls, chunk, contents, GeminiCoach, history, text } from '../support/gemini-model.ts'
import { gate, quietSession, settled } from '../support/voice-model.ts'

const TAB = { role: 'user', parts: [{ text: 'ON SCREEN: the flights tab' }] }
const heard = (words: string): Finalize => new Finalize({ speechId: 1, heard: words, generated: `${words} ...and the tail nobody heard.` })

test('an appended content is not a unit to reconcile', async () => {
  const brain = new GeminiCoach([text('there are three ', 'options this morning')])
  await ask(brain)
  brain.appendToContext(TAB)
  void brain.onFinalize(quietSession, heard('there are three'))
  expect(history(brain)).toEqual(['user: hello', 'model: there are three', 'user: ON SCREEN: the flights tab'])
  // Nor for a finalize too many, which is taken for a greeting.
  void brain.onFinalize(quietSession, heard('ON'))
  expect(history(brain)).toEqual(['user: hello', 'model: there are three', 'user: ON SCREEN: the flights tab', 'model: ON'])
})

test('an append does not save an unanswered call', async () => {
  const brain = new GeminiCoach([calls('slow')])
  brain.gate = gate().promise
  const turn = askInTurn(brain)
  await settled()
  brain.appendToContext(TAB)
  turn.cut()
  await settled()
  expect(history(brain)).toEqual(['user: hello', 'user: ON SCREEN: the flights tab'])
})

test('issue 311: a thought of Gemini keeps its own words and its signature', async () => {
  const thought = { text: 'weighing it up', thought: true, thoughtSignature: 'c2ln' }
  const brain = new GeminiCoach([[chunk([thought]), ...text('there are three options')]])
  await ask(brain)
  void brain.onFinalize(quietSession, heard('there are'))
  expect(contents(brain)[1]).toEqual({ role: 'model', parts: [thought, { text: 'there are' }] })
})
