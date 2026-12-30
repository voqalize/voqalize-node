import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { parse } from 'yaml'
import { VOICE_THINKING } from '../../src/gemini/index.ts'
import { POLICY } from '../../src/stage/index.ts'
import { ToolChoice } from '../../src/voice/index.ts'
import { REPO_ROOT, sharedPath } from './shared.ts'
import { listSurface, renderSurface, type Surface, type SurfaceItem } from './surface-lister.ts'
import { checkMap, MAP_PATH, NODE_PATH, settleMap, type PythonItem, type PythonSurface } from './surface-map.ts'

const item = (id: string, kind: SurfaceItem['kind'], parent: string | null, more: Partial<SurfaceItem> = {}): SurfaceItem =>
  ({ id, kind, parent, signature: '', ...more })

const python: PythonSurface = {
  source: 'sdk 1',
  items: [
    item('p', 'module', null), item('p.A', 'class', 'p'), item('p.A.run', 'method', 'p.A'), item('p.A.size', 'method', 'p.A'),
    item('p.old', 'module', 'p'), item('p.old.X', 'class', 'p.old'), item('p.old.X.y', 'field', 'p.old.X'),
    item('p.later', 'function', 'p'), item('p.gone', 'function', 'p'),
  ] satisfies PythonItem[],
}
const node: Surface = {
  language: 'node', source: 'x',
  items: [
    item('n', 'module', null), item('n.A', 'class', 'n', { aliases: ['n/w.A'] }), item('n.A.run', 'method', 'n.A'),
    item('n.A.size', 'attribute', 'n.A'), item('n.later', 'function', 'n', { stub: true }),
    item('n.Extra', 'interface', 'n'), item('n.Extra.field', 'field', 'n.Extra'),
    item('n.Soon', 'class', 'n'), item('n.Soon.go', 'method', 'n.Soon', { stub: true }),
  ],
}
const GOOD = `
python: sdk 1
items:
  p: {status: same, node: n}
  p.A: {status: same, node: n.A}  # a comment that stays
  p.A.run: {status: differs, node: n.A.run, reason: "a real reason"}
  p.A.size: {status: same, node: n.A.size, kind_ok: "a property, as on Map"}
  p.old: {status: left_out, reason: "a real reason"}
  p.later: {status: pending, phase: 1, node: n.later}
  p.gone: {status: pending, phase: 2, node: n.gone}
node_only:
  n.Extra: {reason: "a real reason"}
  n.Soon: {phase: 2, reason: "a real reason"}
  n.Planned: {phase: 3, reason: "a real reason"}
`
const check = (text: string, nodeItems = node.items) => checkMap(text, python, { ...node, items: nodeItems })
/** What the check says about GOOD with one thing changed. */
const after = (from: string, to: string) => {
  expect(GOOD).toContain(from)
  return check(GOOD.replace(from, to)).problems
}

test('a good map has no problem, and every item is counted, those that inherit left_out too', () => {
  expect(check(GOOD)).toEqual({ problems: [], counts: { same: 3, differs: 1, pending: 2, left_out: 3 } })
})

test.each<[string, string, string, RegExp]>([
  ['an item that is missing', '  p.A: {status: same, node: n.A}  # a comment that stays\n', '', /p\.A: not in the map/],
  ['an item Python does not have', 'items:\n', 'items:\n  p.B: {status: same, node: n}\n', /p\.B: not in Python/],
  ['a status that does not exist', 'p: {status: same', 'p: {status: ok', /p: status must be one of/],
  ['a field that does not exist', '{status: same, node: n}', '{status: same, node: n, note: x}', /unknown field, note/],
  ['a section that does not exist', 'items:', 'more: {}\nitems:', /more: an unknown section/],
  ['another Python version', 'sdk 1', 'sdk 2', /the map is for sdk 2/],
  ['an item twice', 'items:\n', 'items:\n  p: {status: same, node: n}\n', /unique/],
  ['same with no name', '{status: same, node: n.A}', '{status: same}', /same needs the name/],
  ['same with a name that is not there', 'node: n.A}', 'node: n.B}', /n\.B is not in Node/],
  ['a name by its alias', 'node: n.A}', 'node: n/w.A}', /only another name of n\.A/],
  ['same with a reason', 'node: n.A}', 'node: n.A, reason: "a real reason"}', /is it `differs`/],
  ['same for a stub', 'pending, phase: 1, node: n.later', 'same, node: n.later', /n\.later is a stub: pending, not same/],
  ['differs for a stub', 'pending, phase: 1, node: n.later', 'differs, reason: "a real reason", node: n.later', /is a stub: pending, not differs/],
  ['pending for what works', '{status: same, node: n.A}', '{status: pending, phase: 1, node: n.A}', /not pending any more/],
  ['pending with no phase', 'phase: 1, ', '', /needs a phase/],
  ['pending with a phase that does not exist', 'phase: 1, ', 'phase: 5, ', /needs a phase/],
  ['a phase on what is done', '{status: same, node: n.A}', '{status: same, phase: 1, node: n.A}', /phase is only for pending/],
  ['pending with no name', ', node: n.gone', '', /pending needs the name/],
  ['pending with a question in place of a name', 'node: n.gone', 'reason: "not decided: nobody knows"', /pending needs the name/],
  ['differs with no reason', ', reason: "a real reason"}\n  p.A.size', '}\n  p.A.size', /p\.A\.run: needs a real reason/],
  ['a reason of nothing', 'n.A.run, reason: "a real reason"', 'n.A.run, reason: "  \\u200b\\u200b\\u200b\\u200b\\u200b\\u200b\\u200b\\u200b n/a "', /p\.A\.run: needs a real reason/],
  ['left out with no reason', '{status: left_out, reason: "a real reason"}', '{status: left_out}', /p\.old: needs a real reason/],
  ['left out with a name', '{status: left_out, ', '{status: left_out, node: n.A, ', /no node and no kind_ok/],
  ['something under what is left out', 'items:\n', 'items:\n  p.old.X.y: {status: pending, phase: 1, node: n.y}\n', /p\.old is left out/],
  ['kinds that do not fit', ', kind_ok: "a property, as on Map"', '', /a method in Python, a attribute in Node/],
  ['kind_ok where the kinds fit', 'node: n.A}', 'node: n.A, kind_ok: "a property, as on Map"}', /the kinds do fit/],
  ['two names for one', 'node: n.gone', 'node: n.A', /p\.A and p\.gone cannot all be the same/],
  ['a Node item nobody mentions', '  n.Extra: {reason: "a real reason"}\n', '', /n\.Extra: in Node, and not in the map/],
  ['a Node member nobody mentions', 'p.A.run: {status: differs, node: n.A.run, reason: "a real reason"}', 'p.A.run: {status: left_out, reason: "a real reason"}', /n\.A\.run: in Node/],
  ['node_only with no reason', 'n.Extra: {reason: "a real reason"}', 'n.Extra: {}', /needs a real reason/],
  ['node_only for what Python has', 'node_only:\n', 'node_only:\n  n.A: {reason: "a real reason"}\n', /Python has it/],
  ['node_only for a module', 'node_only:\n', 'node_only:\n  n: {reason: "a real reason"}\n', /a whole module/],
  ['node_only with no phase, and not there', 'n.Planned: {phase: 3, ', 'n.Planned: {', /n\.Planned is not in Node/],
  ['node_only with no phase, and a stub under it', 'n.Soon: {phase: 2, ', 'n.Soon: {', /it needs a phase/],
  ['node_only with a phase, and finished', 'n.Extra: {', 'n.Extra: {phase: 1, ', /remove its phase/],
])('refuses %s', (_, from, to, message) => {
  expect(after(from, to).join('\n')).toMatch(message)
})

interface Constants { readonly id?: string; readonly status?: string; readonly valueOk?: string }
const constants = (inPython: Partial<PythonItem>, inNode: Partial<SurfaceItem>, usual = 'same', { id = 'p.C', status = usual, valueOk }: Constants = {}) => {
  const reason = (status === 'differs' ? ', reason: "a real reason"' : '') + (valueOk === undefined ? '' : `, value_ok: "${valueOk}"`)
  return checkMap(
    `python: sdk 1\nitems:\n  ${id}: {status: ${status}, node: n.C${reason}}\nnode_only: {}\n`,
    { source: 'sdk 1', items: [item(id, 'constant', null, inPython)] },
    { ...node, items: [item('n.C', 'constant', null, inNode)] },
  ).problems
}

test.each<[string, Partial<PythonItem>, Partial<SurfaceItem>]>([
  ['the same text', { value: '"a b"' }, { value: '"a b"' }],
  ['a number that Python writes as 45.0', { value: '45.0' }, { value: '45' }],
  ['a list with other spaces', { value: '["a", 1]' }, { value: '["a",1]' }],
  ['a value that Python has not in its list', {}, { value: '"a"' }],
  ['a member of an enum', { kind: 'enum_value', value: '"a"' }, { kind: 'enum_value', value: '"a"' }],
])('takes %s as the same value', (_, inPython, inNode) => {
  expect(constants(inPython, inNode)).toEqual([])
})

test.each<[string, Partial<PythonItem>, Partial<SurfaceItem>]>([
  ['another text', { value: '"a b"' }, { value: '"a  b"' }],
  ['a text for a number', { value: '1' }, { value: '"1"' }],
  ['another number', { value: '45.0' }, { value: '45000' }],
  ['a value that is not JSON', { value: 'Policy(serial=True)' }, { value: '1' }],
  ['another member of an enum', { kind: 'enum_value', value: '"a"' }, { kind: 'enum_value', value: '"b"' }],
  ['a value that Node has not in its list', { value: '"a"' }, {}],
  ['a property that can change', { value: '"a"' }, { kind: 'attribute', value: '"a"' }],
])('refuses %s as the same value', (_, inPython, inNode) => {
  expect(constants(inPython, inNode)).toEqual([expect.stringMatching(/not the same|say why in value_ok/)])
  expect(constants(inPython, inNode, 'differs')).toEqual([])
})

test.each<[string, Partial<PythonItem>, Partial<SurfaceItem>, Constants, RegExp | null]>([
  ['an object that no list can hold', { value: 'Policy(serial=True)' }, {}, {}, null],
  ['an object written in another way', { value: 'Policy(serial=True)' }, { value: '{"serial":true}' }, {}, null],
  ['a property', { value: '"a"' }, { kind: 'attribute' }, {}, null],
  ['another text', { value: '"a"' }, { value: '"b"' }, {}, /value_ok cannot excuse that/],
  ['the same text', { value: '"a"' }, { value: '"a"' }, {}, /the value is the same/],
  ['no value in Python', {}, {}, {}, /Python has no value/],
  ['a reason of nothing', { value: 'P()' }, {}, { valueOk: 'n/a' }, /value_ok needs a real reason/],
  ['a difference', { value: 'P()' }, {}, { status: 'differs' }, /only for same and pending/],
  ['the retry note', { value: '"a"' }, {}, { id: 'voqalize.sdk.voice._RETRY_TEXT' }, /value_ok cannot excuse that/],
])('value_ok, for %s', (_, inPython, inNode, more, message) => {
  const problems = constants(inPython, inNode, 'same', { valueOk: 'an object, not JSON', ...more })
  expect(problems).toEqual(message === null ? [] : [expect.stringMatching(message)])
})

test('the retry note has Python\'s text under `differs` too', () => {
  const id = 'voqalize.sdk.voice._RETRY_TEXT'
  expect(constants({ value: '"a"' }, { value: '"a"' }, 'differs', { id })).toEqual([])
  expect(constants({ value: '"a"' }, { value: '"b"' }, 'differs', { id })).toEqual([expect.stringMatching(/not the same/)])
})

test('a property that holds a function fits a method', () => {
  const items = node.items.map((each) => (each.id === 'n.A.run' ? { ...each, kind: 'field' as const, signature: '(a: string) => void [readonly]' } : each))
  expect(check(GOOD, items).problems).toEqual([])
})

test('settle marks what has landed and nothing else', () => {
  const items = node.items.map(({ stub: _, ...each }) => each)
  items.push(item('n.gone', 'function', 'n'))
  const text = GOOD.replace('node: n.gone}', 'node: n.gone, reason: "a real reason"}')
  const result = settleMap(text, { ...node, items })
  expect(result.settled.toSorted()).toEqual(['n.Soon', 'p.gone', 'p.later'])
  expect(result.text).toBe(text
    .replace('status: pending, phase: 1, node: n.later', 'status: same, node: n.later')
    .replace('status: pending, phase: 2, node: n.gone', 'status: differs, node: n.gone')
    .replace('n.Soon: {phase: 2, ', 'n.Soon: {'))
  expect(check(result.text, items).problems).toEqual([])
  expect(settleMap(GOOD, node)).toEqual({ text: GOOD, settled: [] })
})

// The real map needs Python's list from the shared bench. Until SHARED_PIN says which bench, there may
// be none on this machine; from then on, a bench that is not there fails.
const noBenchYet = process.env['VOQALIZE_SHARED'] === undefined && !existsSync(join(REPO_ROOT, 'parity', 'SHARED_PIN'))

describe('parity/surface.yaml', () => {
  const text = readFileSync(MAP_PATH, 'utf8')
  const map = parse(text) as { items: Record<string, { node?: string; status?: string }>; node_only: Record<string, unknown> }

  test.skipIf(noBenchYet)('accounts for every public item of Python and of this package', () => {
    const real = JSON.parse(readFileSync(sharedPath('surface', 'python.json'), 'utf8')) as PythonSurface
    expect(checkMap(text, real, JSON.parse(readFileSync(NODE_PATH, 'utf8')) as Surface).problems).toEqual([])
  })

  test.skipIf(noBenchYet)('does not let one character of RETRY_TEXT change', () => {
    const real = JSON.parse(readFileSync(sharedPath('surface', 'python.json'), 'utf8')) as PythonSurface
    const listed = JSON.parse(readFileSync(NODE_PATH, 'utf8')) as Surface
    const items = listed.items.map((each) =>
      each.id === 'voqalize/voice.RETRY_TEXT' ? { ...each, value: each.value!.replace('No function ran', 'no function ran') } : each)
    expect(checkMap(text, real, { ...listed, items }).problems).toEqual([
      expect.stringMatching(/^voqalize\.sdk\.voice\._RETRY_TEXT: .* not the same$/),
    ])
  })

  test('is checked against a node.json that says what src/ holds now', async () => {
    const { surface } = await listSurface(REPO_ROOT, { allowMissing: true })
    expect(readFileSync(NODE_PATH, 'utf8')).toBe(renderSurface(surface))
  }, 60_000)

  test('waits for nothing that src/ does not have: the skeleton holds every name', () => {
    const { items } = JSON.parse(readFileSync(NODE_PATH, 'utf8')) as Surface
    const known = new Set(items.map((each) => each.id))
    const missing = Object.entries(map.items).filter(([, entry]) => entry.node !== undefined && !known.has(entry.node))
    expect(missing.map(([id]) => id)).toEqual([])
  })

  test('says that the error of Brain.session differs: Python\'s names __init__', () => {
    const brains = Object.keys(map.items).filter((id) => id.endsWith('Brain.session') && map.items[id]!.status !== 'left_out')
    expect(brains.length).toBeGreaterThanOrEqual(4)
    for (const id of brains) expect(map.items[id]).toMatchObject({ status: 'differs', reason: expect.stringContaining('__init__') })
  })

  // Python's list writes the class of an object into its value, `Policy(retries=0)`. Node's constants
  // are plain objects, or of a type from a model's own library, so the lister records no value for them,
  // and their entries say so in value_ok. This compares them instead, and each with value_ok must be here.
  test.skipIf(noBenchYet)('compares by hand the constants whose value only Python can write', () => {
    const { items } = JSON.parse(readFileSync(NODE_PATH, 'utf8')) as Surface
    const real = JSON.parse(readFileSync(sharedPath('surface', 'python.json'), 'utf8')) as PythonSurface
    const values = new Map(items.map((each) => [each.id, each.value]))
    const uncompared = real.items.filter((each) =>
      each.value !== undefined && ['constant', 'enum_value'].includes(each.kind)
      && map.items[each.id]?.status === 'same' && values.get(map.items[each.id]!.node!) === undefined)
    const word = (value: unknown): string =>
      value === null ? 'None' : typeof value === 'boolean' ? (value ? 'True' : 'False') : typeof value === 'string' ? `'${value}'`
        : Array.isArray(value) ? `(${value.map(word).join(', ')}${value.length === 1 ? ',' : ''})` : String(value)
    const snake = (name: string) => name.replaceAll(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)
    const object = (type: string, value: object) =>
      `${type}(${Object.entries(value).map(([name, field]) => `${snake(name)}=${word(field)}`).join(', ')})`
    expect(Object.fromEntries(uncompared.map((each) => [each.id, each.value]))).toEqual({
      'voqalize.sdk.stage.POLICY':
        `{${Object.entries(POLICY).map(([name, policy]) => `MoveClass.${name.toUpperCase()}: ${object('Policy', policy)}`).join(', ')}}`,
      'voqalize.sdk.voice.ToolChoice.AUTO': object('ToolChoice', ToolChoice.AUTO),
      'voqalize.sdk.voice.ToolChoice.NONE': object('ToolChoice', ToolChoice.NONE),
      'voqalize.sdk.gemini.VOICE_THINKING': `ThinkingConfig(thinking_level=ThinkingLevel.${VOICE_THINKING.thinkingLevel})`,
    })
  })

  test('names the owner of every member it names', () => {
    const names = new Set([...Object.values(map.items).flatMap((entry) => entry.node ?? []), ...Object.keys(map.node_only)])
    const orphans = [...names].filter((name) => {
      const flag = /^(cli:.*) (-|<)[^ ]*$/.exec(name)
      if (flag !== null) return !names.has(flag[1]!)
      const [owner, ...members] = name.replace(/\.\[.*\]$/, '.symbol').split('.')
      return members.length > 0 && !names.has([owner, ...members.slice(0, -1)].join('.'))
    })
    expect(orphans).toEqual([])
  })
})
