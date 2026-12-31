/**
 * What leaves the process and what a tool call is answered with, against Python's (`parity/python/gemini_requests.py`,
 * which has the same tools): the real `@google/genai` sends to a server on this machine.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Content, FunctionCall, FunctionDeclaration, GenerateContentConfig, GoogleGenAI, Part, ThinkingLevel } from '@google/genai'
import { describe, expect, test } from 'vitest'
import { z } from 'zod'
import { BENCH } from '../../parity/runners/bench.ts'
import { Gates } from '../../parity/runners/scripted/brain.ts'
import { ModelServer } from '../../parity/runners/scripted/model-server.ts'
import { GeminiBrain, tool, ToolChoice, type GeminiBrainOptions, type Tool } from '../../src/gemini/index.ts'

interface Answer { brain: 'Probe' | 'Shapes'; tool: string; args: Record<string, unknown> | null; answer: Record<string, unknown> }
const python = JSON.parse(readFileSync(join(BENCH, 'generated/gemini_requests.json'), 'utf8')) as {
  requests: Record<string, object>; answers: Answer[]; refused: Record<string, string>
}

const Section = z.strictObject({ name: z.enum(['glucose', 'meals']).describe('Section to show.') })
  .meta({ title: 'Section', description: 'Which part of the screen to show.' })
const Row = z.object({ name: z.string() }).meta({ id: 'Row' })
const Pick = z.object({
  which: z.enum(['glucose', 'meals']).nullable().default(null), rows: z.array(Row).default([]), order: z.array(z.enum(['glucose', 'meals'])),
}).meta({ title: 'Pick', description: 'A plain model: extra keys allowed, a nested model, an optional choice.' })
const Query = z.strictObject({
  q: z.string(), n: z.int().default(0), tags: z.array(z.string()).default([]), note: z.string().nullable().default(null),
}).meta({ title: 'Query' })
const Tree = z.object({ name: z.string(), get children() { return z.array(Tree).default([]) } })
  .meta({ id: 'Tree', title: 'Tree', description: 'An input that contains itself.' })
const Nothing = z.object({}).meta({ title: 'Nothing', description: 'An input without fields.' })
const fail = (text: string): never => { throw new RangeError(text) }

class Probe extends GeminiBrain {
  override get tools(): readonly Tool[] {
    return [
      tool({ name: 'show', description: 'Put a section of the screen in front of the caller.', input: Section, output: z.string(), run: () => 'shown' }),
      tool({ name: 'ping', description: 'Say hello to nothing in particular.', output: z.string(), run: () => 'pong' }),
      tool({ name: 'lookup', description: 'Read a number the model needs to answer.', needsResultNow: true, output: z.int(), run: () => 42 }),
      tool({
        name: 'search', description: 'Search the catalogue.\n\nIndented second paragraph, as a docstring has it.', input: Query,
        output: z.record(z.string(), z.int()), run: ({ q }) => fail(`nothing for ${q}`),
      }),
      tool({ name: 'pick', description: 'Pick one.', input: Pick, output: z.enum(['glucose', 'meals']), run: () => 'meals' as const }),
      tool({ name: 'plant', description: 'Plant a tree.', input: Tree, output: z.string(), run: () => fail('no room') }),
      tool({ name: 'nothing', description: 'Take an input without fields.', input: Nothing, output: z.string(), run: () => fail('nothing to do') }),
    ]
  }
  now(request: GenerateContentConfig): GenerateContentConfig { return this.answerNowRequest(request) }
  request(tools: ToolChoice | null): GenerateContentConfig { return this.turnRequest(tools) }
  retryNote(): Content { return this.retryNoteTurn() }
  async send(contents: Content[], request: GenerateContentConfig): Promise<void> {
    for await (const _ of this.modelStream(contents, request, new AbortController().signal));
  }
  async answer(call: FunctionCall): Promise<Part> {
    return this.run(this.requestTools(this.request(null)).get(call.name!), call, new AbortController().signal)
  }
}
class Bare extends Probe { override get tools() { return [] } }
class Shapes extends Probe {
  override get tools(): readonly Tool[] {
    return [
      tool({ name: 'bare', description: '', input: Query, output: z.null(), run: () => undefined as unknown as null }),
      tool({ name: 'rows', description: 'Rows.', input: Query, output: z.array(Row), run: () => [{ name: 'one' }] }),
      tool({ name: 'maybe', description: 'Maybe.', input: Query, output: z.int().nullable(), run: () => null }),
      tool({ name: 'flag', description: 'Flag.', input: Query, output: z.boolean(), run: () => true }),
      tool({ name: 'ratio', description: 'Ratio.', input: Query, output: z.number(), run: () => 0.5 }),
      tool({ name: 'boom', description: 'Fail.', output: z.string(), run: () => fail('kaboom') }),
    ]
  }
}

const user = (...parts: Part[]): Content => ({ role: 'user', parts })
const HELLO = [user({ text: 'hello' })]
/** A conversation with every kind of part that the brain keeps. */
const history = (): Content[] => [
  ...HELLO,
  {
    role: 'model',
    parts: [
      { text: 'weighing it up', thought: true, thoughtSignature: btoa('sig-1') },
      { text: 'Opening it now.' },
      { functionCall: { id: 'call-7', name: 'show', args: { args: { name: 'glucose' } } }, thoughtSignature: btoa('sig-2') },
      { functionCall: { name: 'search', args: { args: { q: 'tea', n: 3 } } } },
    ],
  },
  user(
    { functionResponse: { id: 'call-7', name: 'show', response: { result: 'shown' } } },
    { functionResponse: { name: 'search', response: { error: 'there is no such tool' } } },
  ),
  user(),
  user({ text: 'and the meals?' }, { inlineData: { data: btoa('png'), mimeType: 'image/png' } }),
]

async function sent(Brain: typeof Probe, build: (brain: Probe) => [Content[], GenerateContentConfig], options: Partial<GeminiBrainOptions> = {}): Promise<object> {
  await using server = await ModelServer.start('gemini', [], new Gates())
  const brain = new Brain({ client: server.client() as GoogleGenAI, systemInstruction: 'be brief', model: 'a-model', ...options })
  await brain.send(...build(brain))
  expect(server.requests.map(({ path }) => path)).toEqual([expect.stringMatching(/^\/v1\w*\/models\/a-model:streamGenerateContent\?alt=sse$/)]) // the version is the client's
  return server.requests[0]!.body
}

const REQUESTS: Record<string, () => Promise<object>> = {
  no_tools: () => sent(Bare, (b) => [HELLO, b.request(null)]),
  none_without_tools: () => sent(Bare, (b) => [HELLO, b.request(ToolChoice.NONE)]),
  answer_now_without_tools: () => sent(Bare, (b) => [HELLO, b.now(b.request(null))]),
  auto: () => sent(Probe, (b) => [history(), b.request(ToolChoice.AUTO)]),
  none: () => sent(Probe, (b) => [history(), b.request(ToolChoice.NONE)]),
  only: () => sent(Probe, (b) => [history(), b.request(ToolChoice.only('show'))]),
  answer_now: () => sent(Probe, (b) => [history(), b.now(b.request(null))]),
  retry: () => sent(Probe, (b) => [[...history(), b.retryNote()], b.request(null)]),
  thinking_and_prompt: () => sent(Probe, (b) => {
    b.systemInstruction = 'be very brief'
    return [HELLO, b.request(null)]
  }, { thinking: { thinkingLevel: 'LOW' as ThinkingLevel } }),
  shapes: () => sent(Shapes, (b) => [HELLO, b.request(null)]),
}

const NAMES: Record<string, string> = {
  parameters_json_schema: 'parametersJsonSchema', response_json_schema: 'responseJsonSchema', thinking_level: 'thinkingLevel', mime_type: 'mimeType',
}
type Defs = Record<string, object>
/**
 * One form for both languages. Python's package writes a few names in snake case, which the API reads the same. In a
 * schema: no titles; references in place, looked up where the API does, at the top; what zod writes of every whole
 * number, "x or null" and map as the judge of layer 6 reads it. One that contains itself is read a few levels deep.
 */
function plain(value: unknown, defs: Defs = {}, depth = 0): unknown {
  if (depth > 20) return '...'
  if (Array.isArray(value)) return value.map((each) => plain(each, defs, depth + 1))
  if (typeof value !== 'object' || value === null) return value
  const { $defs, $ref, ...rest } = value as { $defs?: Defs; $ref?: string }
  if ($ref !== undefined) {
    const name = $ref.replace('#/$defs/', '')
    if (defs[name] === undefined) throw new Error(`${$ref} is not at the top`)
    return plain({ ...defs[name], ...rest }, defs, depth)
  }
  const { type, ...others } = rest as { type?: unknown }
  const orNull = Array.isArray(type) ? { ...others, anyOf: type.map((each) => ({ type: each as unknown })) } : rest
  return Object.fromEntries(
    Object.entries(orNull)
      .filter(([key, v]) => !(key === 'title' && typeof v === 'string') && !(key === 'propertyNames' && JSON.stringify(v) === '{"type":"string"}') && Math.abs(v as number) !== Number.MAX_SAFE_INTEGER)
      .map(([key, v]) => {
        const name = NAMES[key] ?? key
        return [name, plain(v, name.endsWith('JsonSchema') ? (v as { $defs?: Defs }).$defs : defs, depth + 1)]
      }),
  )
}

describe('the body of a request is the one of Python', () => {
  test('and none is left out', () => expect(Object.keys(REQUESTS).sort()).toEqual(Object.keys(python.requests).sort()))
  test.each(Object.keys(python.requests))('%s', async (name) => {
    expect(plain(await REQUESTS[name]!())).toEqual(plain(python.requests[name]))
  })
})

test.each(python.answers)('$brain.$tool($args) is answered as in Python', async ({ brain, tool: name, args, answer }) => {
  const made = new { Probe, Shapes }[brain]({ client: { models: { generateContentStream: fail } } as unknown as GoogleGenAI, systemInstruction: '' })
  const { functionResponse } = await made.answer({ id: 'call-1', name, ...(args && { args }) })
  // Two things JavaScript does not have: the module of a class, and pydantic's text about what was refused.
  const same = (part: unknown): string =>
    JSON.stringify(part).replace("<class '__main__.", "<class '").replace(/(due to error ).*(?="\}\}$)/, '$1...')
  expect(JSON.parse(same(functionResponse))).toEqual(JSON.parse(same(answer)))
})

test.each(Object.entries(python.refused))('appendToContext refuses the role %s in the words of Python', (role, message) => {
  const brain = new Bare({ client: { models: { generateContentStream: fail } } as unknown as GoogleGenAI, systemInstruction: '' })
  const content = (role === 'None' ? { parts: [] } : { role, parts: [] }) satisfies Content
  expect(() => brain.appendToContext(content)).toThrow(new RangeError(message))
})

const quiet = { client: { models: { generateContentStream: fail } } as unknown as GoogleGenAI, systemInstruction: '' }

test('C2: what is nested in the arguments of a tool that failed prints as an object', async () => {
  class Failing extends Probe {
    override get tools(): readonly Tool[] { return [tool({ name: 'pick', description: '', input: Pick, run: () => fail('none left') })] }
  }
  const args = { rows: [{ name: 'a' }], order: ['meals'] }
  const { functionResponse } = await new Failing(quiet).answer({ name: 'pick', args: { args } })
  // Python has `rows=[Row(name='a')]`.
  expect(functionResponse!.response!['error']).toContain(" with converted arguments {'args': Pick(which=None, rows=[{'name': 'a'}], order=['meals'])} from ")
})

test('C8: the schema of a result is told to Gemini, beside an input as in Python', () => {
  class Counting extends Probe {
    override get tools(): readonly Tool[] {
      const options = { name: 'count', description: '', input: Nothing, run: () => 1 }
      return [tool({ ...options, output: z.int().describe('How many.') }), tool({ ...options, name: 'silent' })]
    }
  }
  const [{ functionDeclarations }] = new Counting(quiet).request(null).tools as [{ functionDeclarations: FunctionDeclaration[] }]
  expect(functionDeclarations[0]!.responseJsonSchema).toMatchObject({ type: 'integer', description: 'How many.' })
  expect(functionDeclarations[1]).not.toHaveProperty('responseJsonSchema')
})

test('C9: an input that contains itself is told to Gemini with a reference', () => {
  const [{ functionDeclarations }] = new Probe(quiet).request(null).tools as [{ functionDeclarations: FunctionDeclaration[] }]
  const { $defs, properties } = functionDeclarations.find(({ name }) => name === 'plant')!.parametersJsonSchema as { $defs: Record<string, unknown>; properties: { args: object } }
  const [name] = Object.keys($defs)
  expect(JSON.stringify(properties.args)).toContain(`"$ref":"#/$defs/${name}"`)
  expect(JSON.stringify($defs)).toContain(`"$ref":"#/$defs/${name}"`)
})
