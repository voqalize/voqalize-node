/** Port of `unit/test_gemini_thinking.py`: a brain picks its model's thinking level; unset, it is the voice floor. */
import type { ThinkingConfig, ThinkingLevel } from '@google/genai'
import { expect, test } from 'vitest'
import { VOICE_THINKING } from '../../src/gemini/index.ts'
import { ask, GeminiCoach, text } from '../support/gemini-model.ts'

test('thinking defaults to the voice floor', async () => {
  const brain = new GeminiCoach([text('Hi.')])
  await ask(brain)
  expect(VOICE_THINKING).toEqual({ thinkingLevel: 'MINIMAL' })
  expect(brain.scripted.configs[0]!.thinkingConfig).toBe(VOICE_THINKING)
})

test.each<ThinkingConfig>([{ thinkingLevel: 'LOW' as ThinkingLevel }, { thinkingBudget: 0 }, {}])('a brain can choose %j', async (thinking) => {
  const brain = new GeminiCoach([text('Hi.')], { thinking })
  await ask(brain)
  expect(brain.scripted.configs[0]!.thinkingConfig).toBe(thinking)
})
