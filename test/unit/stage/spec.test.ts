/**
 * Port of `unit/stage/test_spec.py`. The tests of `render_python` became those of `renderBrain`, in
 * `brain-module.test.ts`; Node has no word that a field cannot be called, so the one on Python's keywords
 * is there turned round. Every rule and every message is held to Python in `spec-python.test.ts`.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, test } from 'vitest'
import { loadSpec, MoveClass, pageSpec, REACT_GAP_MS, REACT_QUIET_MS, renderPrompt, renderTypescript, specSchema, type StageSpec } from '../../../src/stage/index.ts'
import { REPO_ROOT } from '../../../parity/runners/bench.ts'
import { temporaryFolder, voqalize } from '../../support/cli.ts'
import { refused, shop, SHOP, SHOW, small, type Document } from '../../support/stage-spec.ts'

test('a spec becomes the moves that a Stage runs', () => {
  const spec = loadSpec(SHOP)
  const moves = spec.moveSet()
  expect([...moves.verbs]).toEqual(['show'])
  expect(moves.get('shop.filter')).toMatchObject({
    class: MoveClass.REVERSIBLE, args: ['category_path', 'color', 'sort', 'qty'], objects: ['filter', 'filtro'],
  })
  expect(spec.promptLines()).toEqual(['{show: Heading} scrolls to it.'])
})

test('a spec loads from a file, a URL, a text or a document', () => {
  const path = join(temporaryFolder(), 'scene.json')
  writeFileSync(path, JSON.stringify(SHOP))
  const want = loadSpec(SHOP)
  for (const source of [path, pathToFileURL(path), JSON.stringify(SHOP), `\n ${JSON.stringify(SHOP)}`]) {
    expect(loadSpec(source)).toEqual(want)
    expect(loadSpec(source).sha256).toBe(want.sha256)
  }
})

test.each<[Document, string]>([
  [{ verb: 'Show' }, "moves.0: move 'core.show': verb 'Show' must be one lowercase word of 2 to 12 letters, with no digit, underscore or dot"],
  [{ verb: 'name' }, "moves.0: move 'core.show': 'name' names a function call, and a reply that writes it is held back as one; choose another verb"],
  [{ args: [...'abcde'].map((name) => ({ name })) }, "moves.0: move 'core.show' is a cue and takes 5 arguments; a cue carries at most 4"],
  [{ args: [{ name: 'a', type: 'array' }] }, "moves.0: move 'core.show' is a cue; a cue's arguments are words"],
  [{ args: [{ name: 'a' }, { name: 'a' }] }, "moves.0: move 'core.show' names an argument twice"],
  [{ args: [{ name: 'a', type: 'integer', enum: ['1'] }] }, "moves.0.args.0: argument 'a': only a string takes an enum"],
  [{ args: [{ name: 'a', optional: true, default: 'x' }] }, "moves.0.args.0: argument 'a': a default already makes it optional; drop 'optional'"],
  [{ class: 'confirmed' }, "moves.0: move 'core.show' is confirmed, which is only ever made by a tool; give it no verb"],
  [{ class: 'commit' }, "moves.0.class: Input should be 'look', 'navigate', 'reversible' or 'confirmed'"],
  [{ surprise: 1 }, 'moves.0.surprise: Extra inputs are not permitted'],
])('a bad move fails when the spec is loaded: %j', (change, why) => {
  expect(refused(shop({ moves: [{ ...SHOW, ...change }] }))).toBe(why)
})

test('one id or one verb twice is refused', () => {
  expect(refused(shop({ moves: [SHOW, SHOW] }))).toBe("two moves have the id 'core.show'")
  expect(refused(shop({ moves: [SHOW, { ...SHOW, id: 'core.show2' }] }))).toBe("moves 'core.show' and 'core.show2' share the verb 'show'")
})

test('the hash ignores where the schema is, and follows the moves', () => {
  const { sha256 } = loadSpec(SHOP)
  expect(loadSpec(shop({ $schema: 'elsewhere.json' })).sha256).toBe(sha256)
  expect(loadSpec(shop({ id: 'other' })).sha256).not.toBe(sha256)
})

test('the page gets only what it reads', () => {
  const text = renderTypescript(loadSpec(SHOP), { source: 'scene.json', command: 'c' })
  const body = JSON.parse(text.split('defineScene(')[1]!.split(');\n')[0]!) as { moves: Document[] }
  expect(body).toEqual(pageSpec(loadSpec(SHOP)))
  expect(body.moves.map(({ id }) => id)).toEqual(['core.show', 'shop.filter', 'shop.checkout'])
  for (const gone of ['claims', 'objects', 'say', 'doc', 'notes']) for (const move of body.moves) expect(move).not.toHaveProperty(gone)
  expect(body.moves[0]!['args']).toEqual([{ name: 'target' }])
  expect(body).not.toHaveProperty('languages')
  expect(text).toContain('import { defineScene } from "@voqalize/stage";')
})

test("the prompt's lines are the say lines of the cues", () => {
  expect(renderPrompt(loadSpec(SHOP))).toBe('{show: Heading} scrolls to it.\n')
  expect(renderPrompt(loadSpec(small()))).toBe('')
  const quiet = { id: 'm', class: 'look', say: 'No verb, so no cue.' }
  expect(renderPrompt(loadSpec(small({ moves: [quiet, { ...SHOW, say: '' }] })))).toBe('')
})

test('the command writes all three and checks', async () => {
  const folder = temporaryFolder()
  const at = (name: string): string => join(folder, name)
  writeFileSync(at('scene.json'), JSON.stringify(SHOP))
  const files = ['--brain', at('moves.ts'), '--ts', at('scene.gen.ts'), '--prompt', at('cues.txt')]
  expect(await voqalize('stage', 'gen', at('scene.json'), ...files)).toEqual({
    code: 0, stdout: '', stderr: `3 moves → ${at('moves.ts')}\n3 moves → ${at('scene.gen.ts')}\n1 cue line → ${at('cues.txt')}\n`,
  })
  const read = (name: string): string => readFileSync(at(name), 'utf8')
  expect(read('moves.ts')).toContain('export const MOVES: MoveSet = SPEC.moveSet();')
  expect(read('scene.gen.ts')).toContain('defineScene(')
  expect(read('cues.txt')).toMatch(/^\{show:/)
  expect(await voqalize('stage', 'check', at('scene.json'))).toMatchObject({ code: 0, stdout: expect.stringContaining('3 moves, 1 cue') })
  expect((await voqalize('types', '--scene', at('scene.json'), '-o', at('t.ts'))).code).toBe(0)
  expect(read('t.ts')).toBe(read('moves.ts').replace(files.join(' '), `--brain ${at('t.ts')}`))
  writeFileSync(at('bad.json'), JSON.stringify(shop({ stage: 2 })))
  expect(await voqalize('stage', 'check', at('bad.json'))).toEqual({
    // Approved difference: our own heading in place of pydantic's.
    code: 1, stdout: '', stderr: `voqalize stage: ${at('bad.json')} is not a valid Stage Spec\nstage: Input should be 1\n`,
  })
})

test('the command says what it cannot do', async () => {
  const path = 'parity/stage/specs/minimal.json'
  expect(await voqalize('stage', 'gen', path)).toEqual({
    code: 1, stdout: '', stderr: 'voqalize stage gen: say what to write: --brain, --ts, --json and/or --prompt\n',
  })
  // A path is a path, whatever it looks like.
  expect(await voqalize('stage', 'check', '{"stage": 1, "id": "shop"}')).toMatchObject({ code: 1, stderr: 'voqalize stage: no spec at {"stage": 1, "id": "shop"}\n' })
  // Python ends with a traceback here, and the same code.
  const folder = temporaryFolder()
  expect(await voqalize('stage', 'gen', path, '--ts', join(folder, 'no', 'x.ts'))).toMatchObject({ code: 1, stderr: expect.stringContaining('ENOENT') })
  expect(await voqalize('stage', 'check', folder)).toMatchObject({ code: 1, stderr: expect.stringContaining('EISDIR') })
})

test('a spec is frozen, all of it', () => {
  const spec = loadSpec(shop({
    kits: [{ id: 'watch', major: 1, events: { 'view.changed': { react: 'silent' } } }],
    plugins: [{ name: 'p', major: 1, side: 'page', class: 'look', deadline_ms: 5, args: [{ name: 'a' }], output: [{ name: 'b', type: 'object', fields: [{ name: 'c' }] }] }],
  }))
  expect(() => Object.assign(spec, { id: 'x' })).toThrow(TypeError)
  const loose: string[] = []
  const look = (value: unknown, path: string): void => {
    if (typeof value !== 'object' || value === null) return
    if (!Object.isFrozen(value)) loose.push(path)
    for (const [key, item] of Object.entries(value)) look(item, `${path}.${key}`)
  }
  look(spec, 'spec')
  expect(loose).toEqual([])
})

// Not in Python's file.

test('what a spec does not have is undefined', () => {
  const spec = loadSpec(shop({ slices: [{ id: 'cart', fields: [{ name: 'n' }] }], events: [{ id: 'cart.set', slice: 'cart' }] }))
  expect([spec.get('shop.filter')?.doc, spec.slice('cart')?.window, spec.event('cart.set')?.op]).toEqual(['Filter a listing.', 20, 'merge'])
  for (const id of ['nope', 'constructor', '']) expect([spec.get(id), spec.slice(id), spec.event(id)]).toEqual([undefined, undefined, undefined])
})

test('which arguments are required, and which fields a note may print', () => {
  const args = [{ name: 'a' }, { name: 'b', optional: true }, { name: 'c', default: '' }, { name: 'd', type: 'boolean', default: false }]
  const fields = [{ name: 'a' }, { name: 'b', private: true }, { name: 'c', type: 'array' }, { name: 'd', type: 'object', fields: [{ name: 'x' }] }]
  const spec = loadSpec(small({ moves: [{ id: 'm', class: 'look', args }], slices: [{ id: 's', fields }] }))
  expect(spec.get('m')!.args.map(({ required }) => required)).toEqual([true, false, false, false])
  expect(spec.slice('s')!.fields.map(({ sayable }) => sayable)).toEqual([true, false, false, false])
})

const withDefault = (text: string): string =>
  `{"stage": 1, "id": "shop", "moves": [{"id": "m", "class": "look", "args": [{"name": "x", "type": "number", "default": ${text}}]}]}`
const written = (spec: StageSpec): string => /"default":([^,]+)/.exec(spec.canonical())![1]!

test('the text says how a number was written, and a parsed document does not', () => {
  for (const [text, want, parsed] of [
    ['1', '1', '1'], ['1.0', '1.0', '1'], ['1e3', '1000.0', '1000'], ['-0.0', '-0.0', '-0.0'], ['1.5', '1.5', '1.5'],
    ['9007199254740993', '9007199254740993', '9007199254740992.0'], ['1E+22', '1e+22', '1e+22'], ['1e-7', '1e-07', '1e-07'],
  ] as const) {
    expect(written(loadSpec(withDefault(text)))).toBe(want)
    expect(written(loadSpec(JSON.parse(withDefault(text)) as Document))).toBe(parsed)
  }
  const long = { ...(JSON.parse(withDefault('0')) as { moves: [{ args: [Document] }] }) }
  long.moves[0].args[0]['default'] = 9007199254740993n
  expect(written(loadSpec(long as unknown as Document))).toBe('9007199254740993')
})

test('a broken text says where', () => {
  expect(refused('{"stage": 1,\n "id": "shop",\n}')).toBe('Invalid JSON: trailing comma at line 3 column 1')
  expect(refused('{"stage": 1, "id": "sh')).toBe('Invalid JSON: EOF while parsing a string at line 1 column 22')
  expect(refused('{"stage": 1, "id": "\ud800"}')).toMatch(/^Invalid JSON: half of a surrogate pair/)
})

test('every problem is told at once, each on its line', () => {
  expect(refused({ stage: 2, moves: [{ id: 'A' }], extra: 1 }).split('\n')).toEqual([
    'stage: Input should be 1',
    'id: Field required',
    "moves.0.id: String should match pattern '^[a-z][a-z0-9_]*(\\.[a-z][a-z0-9_]*)*$'",
    'moves.0.class: Field required',
    'extra: Extra inputs are not permitted',
  ])
})

test('a document that is no JSON is refused, not followed', () => {
  const circle: Document = small()
  circle['moves'] = [circle]
  expect(refused(circle)).toBe('moves.0: it contains itself')
  expect(refused(small({ languages: [() => {}] }))).toBe('languages.0: Input should be a JSON value, not function')
  expect(refused(small({ languages: ['\ud800'] }))).toContain('languages.0: Input should be a valid string')
  let deep: unknown = []
  for (let i = 0; i < 100_000; i++) deep = [deep]
  expect(refused(small({ languages: deep }))).toMatch(/: recursion limit exceeded$/)
  expect(refused(`{"a":${'['.repeat(100_000)}`)).toMatch(/^Invalid JSON: recursion limit exceeded/)
  expect(refused([] as unknown as Document)).toBe('Input should be an object')
  // Undefined is not there, as in JSON.stringify.
  expect(loadSpec(small({ $schema: undefined })).$schema).toBeNull()
})

test('a file that is not there, or not UTF-8, says so', () => {
  expect(() => loadSpec('no/such.json')).toThrow(expect.objectContaining({ code: 'ENOENT' }))
  const path = join(temporaryFolder(), 'latin.json')
  writeFileSync(path, Buffer.from('{"stage": 1, "id": "a\xf1o"}', 'latin1'))
  expect(refused(path)).toBe('Invalid JSON: the file is not UTF-8')
  // Python takes no byte order mark either.
  writeFileSync(path, '\ufeff{"stage": 1, "id": "shop"}')
  expect(refused(path)).toBe('Invalid JSON: expected value at line 1 column 1')
})

test('the schema is the file that Python writes, new each time', () => {
  const schema = specSchema()
  expect(schema).toEqual(JSON.parse(readFileSync(join(REPO_ROOT, 'src/stage/stage.schema.json'), 'utf8')))
  expect(schema).toMatchObject({ title: 'Stage Spec', additionalProperties: false, required: ['stage', 'id'] })
  schema['title'] = 'mine'
  expect(specSchema()['title']).toBe('Stage Spec')
})

test('a spec with very many problems says them all', () => {
  const said = refused({ stage: 1, id: 'x', moves: Array(200_000).fill(1) }).split('\n')
  expect([said.length, said[0], said.at(-1)]).toEqual([200_000, 'moves.0: Input should be an object', 'moves.199999: Input should be an object'])
})

test("a class goes by Python's name too, and so does the schema", () => {
  const plugin = { name: 'p', major: 1, side: 'page', cls: 'look', deadline_ms: 5 }
  expect(loadSpec(small({ plugins: [plugin] })).plugins[0]!.class).toBe('look')
  expect(loadSpec(small({ schema_: 'x' })).$schema).toBe('x')
  expect(loadSpec(small({ moves: [{ id: 'm', cls: 'look' }] })).moves[0]!.class).toBe('look')
})

test("the times for a remark are Python's", () => expect([REACT_GAP_MS, REACT_QUIET_MS]).toEqual([30_000, 1500]))

test('an empty argument is not swallowed', async () => {
  const good = 'parity/stage/specs/minimal.json'
  for (const files of [['', good], [good, '']]) {
    expect(await voqalize('stage', 'check', ...files)).toMatchObject({ code: 1, stderr: expect.stringContaining('EISDIR') })
  }
  expect(await voqalize('stage', 'gen', good, '--ts=')).toEqual({
    code: 1, stdout: '', stderr: 'voqalize stage gen: say what to write: --brain, --ts, --json and/or --prompt\n',
  })
  const json = join(temporaryFolder(), 'x.json')
  expect(await voqalize('stage', 'gen', good, '--ts=', '--json', json)).toEqual({ code: 0, stdout: '', stderr: `0 moves → ${json}\n` })
  expect(await voqalize('stage', 'schema', '--out=')).toMatchObject({ code: 0, stderr: '', stdout: expect.stringMatching(/^\{/) })
  expect(await voqalize('stage', 'check', '--budget=', good)).toMatchObject({ code: 2 })
  expect(await voqalize('types', '')).toEqual({ code: 1, stdout: '', stderr: 'voqalize types: name the module that declares your actions\n' })
  expect(await voqalize('types', '--scene=')).toMatchObject({ code: 1, stderr: 'voqalize types: name the module that declares your actions\n' })
  expect(await voqalize('types', '--scene', good, '--out=')).toMatchObject({ code: 1, stderr: 'voqalize types --scene: say where with -o\n' })
  for (const words of [[''], ['', 'types'], ['stage', '']]) {
    expect(await voqalize(...words)).toMatchObject({ code: 2, stderr: expect.stringContaining("there is no command ''") })
  }
})
