/**
 * Actions reach the page from anywhere in a session, with or without a turn, as RTVI's `ui-command`:
 * the action's name, and its fields under `payload`. Nothing answers them: an answer is an ordinary
 * `client-message`, which lands at `onRtvi`. Ports `e2e_cortex/test_e2e_session_action.py`.
 */
import { expect, test } from 'vitest'
import { z } from 'zod'
import { Brain, defineAction, type RTVIMessage, type Session, type Speech, type UserMessage } from '../../src/index.ts'
import { RTVIFrame, RTVIType, SessionStartFrame, UserMessageFrame, type Frame } from '../../src/wire/index.ts'
import type { VoiceSide } from '../support/net.ts'
import { until } from '../support/net.ts'
import { call } from './setup.ts'

// Python needs an alias for `from`, which is a word of the language there. Here it is the field's name.
const Row = z.object({ label: z.string().default(''), from: z.string().default('') })
const RenderInit = defineAction('render_init', z.object({ address: z.string(), rows: z.array(Row).default([]) }))
const RenderTurn = defineAction('render_turn', z.object({ text: z.string() }))

const isCommand = (frame: Frame): frame is RTVIFrame => frame.frame === 'RTVIFrame' && frame.type === RTVIType.UI_COMMAND
const uiCommands = async (client: VoiceSide, count: number): Promise<unknown[]> =>
  (await client.collectUntil((frames) => frames.filter(isCommand).length >= count)).filter(isCommand).map((frame) => frame.data)

test('actions of a session and of a turn arrive in the same envelope', async () => {
  class ActionBrain extends Brain {
    override onSessionStart(session: Session): void {
      session.dispatch(RenderInit({ address: 'Home', rows: [{ label: 'l', from: 'BLR' }] }))
    }
    override async *onUserMessage(session: Session, msg: UserMessage): AsyncGenerator<Speech, void, void> {
      session.dispatch(RenderTurn({ text: msg.text }))
    }
  }
  const { client } = await call({ brain: () => new ActionBrain() })
  await client.send(new SessionStartFrame({ turnId: 1n, sessionId: 's1' }))
  await client.send(new UserMessageFrame({ turnId: 2n, text: 'hi there' }))
  expect(await uiCommands(client, 2)).toEqual([
    { command: 'render_init', payload: { address: 'Home', rows: [{ label: 'l', from: 'BLR' }] } },
    { command: 'render_turn', payload: { text: 'hi there' } },
  ])
})

test('the app answers with an ordinary client message', async () => {
  const answers: unknown[] = []
  class AskingBrain extends Brain {
    override onSessionStart(session: Session): void {
      session.dispatch(RenderInit({ address: 'Home' }))
    }
    override onRtvi(_: Session, msg: RTVIMessage): void {
      if (msg.type === RTVIType.CLIENT_MESSAGE) answers.push(msg.data)
    }
    override async *onUserMessage(): AsyncGenerator<Speech, void, void> {}
  }
  const { client } = await call({ brain: () => new AskingBrain() }, 's-cb', 'cb')
  await client.send(new SessionStartFrame({ turnId: 1n, sessionId: 's-cb' }))
  const [asked] = (await uiCommands(client, 1)) as [{ command: string }]
  const data = { t: 'answered', d: { command: asked.command, picked: 'first' } }
  await client.send(new RTVIFrame({ type: RTVIType.CLIENT_MESSAGE, data }))
  await until(() => answers.length > 0)
  expect(answers).toEqual([{ t: 'answered', d: { command: 'render_init', picked: 'first' } }])
})
