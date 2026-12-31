/** `voqalize types` against Python's own text, on shapes that Python cannot write, and how it is called. */
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import process from 'node:process'
import { describe, expect, test } from 'vitest'
import { z } from 'zod'
import { REPO_ROOT } from '../parity/runners/bench.ts'
import { COMMANDS } from '../src/cli/commands.ts'
import { definitionsIn, render } from '../src/cli/types.ts'
import { defineAction, defineEvent, type Schema } from '../src/index.ts'
import { temporaryFolder, voqalize } from './support/cli.ts'

const MAIN = join(REPO_ROOT, 'src', 'cli', 'main.ts')
const FIXTURES = join(REPO_ROOT, 'test', 'fixtures', 'types')
const PYTHON = join(REPO_ROOT, 'parity', 'generated', 'types')
const NAMES = { union: 'UiAction', eventUnion: 'AppEvent', source: 'm.ts', command: 'voqalize types m.ts' }

const typesOf = (module: object): string => {
  const { actions, events } = definitionsIn(module)
  return render(actions, events, NAMES)
}
/** Only the shapes: no head, and none of the unions. */
const shapesOf = (module: object): string =>
  typesOf(module).split('\n').slice(6).join('\n').split('/** Everything ')[0]!.trimEnd()

/** Python's text of rev2, with the one line that differs as Node writes it. */
function withWholeFloat(python: string): string {
  // JavaScript cannot tell 1.0 from 1. Approved by the owner on 2026-12-30: doc/progress.md, "Numbers and odd inputs".
  const [written, here] = ['export type Ratio = 0.5 | 1.0 | 0.25;\n', 'export type Ratio = 0.5 | 1 | 0.25;\n']
  expect(python.split(written)).toHaveLength(2)
  return python.replace(written, here)
}

describe('the same shapes give the same text as in Python', () => {
  // When a file is missing, `npm run parity:generate` has not been run.
  test.each(['screen', 'rev1', 'rev2', 'rev3', 'tags'])('%s', async (name) => {
    const module = join(FIXTURES, `${name}.ts`)
    const { stdout } = await voqalize('types', module)
    expect(await voqalize('types', module, '--out=')).toEqual({ code: 0, stdout, stderr: '' })
    const python = readFileSync(join(PYTHON, `${name}.ts`), 'utf8')
    expect(stdout.replaceAll(module, `${name}/actions.py`)).toBe(name === 'rev2' ? withWholeFloat(python) : python)
  })
})

describe('shapes that Python has not', () => {
  test('named shapes come in the order of Python, where an emoji-like letter is after the rest', () => {
    const shape = (id: string) => z.object({ a: z.string() }).meta({ id })
    const Show = defineAction('show', z.object({ one: shape('\u{1d400}'), two: shape('\ufb00'), three: shape('B') }))
    expect(Array.from(shapesOf({ Show }).matchAll(/^export interface (\S+)/gm), ([, name]) => name)).toEqual(['Show', 'B', '\ufb00', '\u{1d400}'])
  })

  test('an object without a name is written in place, and what an action leaves out is null', () => {
    const Show = defineAction('show', z.object({
      at: z.object({ x: z.number(), 'y y': z.number().optional() }).optional(),
      list: z.array(z.object({ a: z.string().nullable() })),
      either: z.array(z.union([z.object({ a: z.string() }), z.object({ b: z.string() })])),
      by: z.array(z.record(z.string(), z.string().nullable())),
      none: z.object({}),
      any: z.unknown().optional(),
      loose: z.record(z.string(), z.unknown()).nullish(),
      both: z.intersection(z.object({ a: z.string() }), z.object({ b: z.string().optional() })),
      kind: z.discriminatedUnion('t', [z.object({ t: z.literal('a') }), z.object({ t: z.literal(2) })]),
    }))
    expect(shapesOf({ Show })).toBe(`export interface Show {
  at: { x: number; "y y": number | null } | null;

  list: { a: string | null }[];

  either: ({ a: string } | { b: string })[];

  by: (Record<string, string | null>)[];

  none: Record<string, never>;

  any: unknown;

  loose: Record<string, unknown> | null;

  both: { a: string; b: string | null };

  kind: { t: 'a' } | { t: 2 };
}`)
  })

  test('an event says what may be left out, at every depth', () => {
    const Set_ = defineEvent('set', z.object({ at: z.object({ x: z.int().optional() }).optional(), n: z.number() }))
    expect(shapesOf({ Set_ })).toBe(`export interface Set_ {
  at?: { x?: number };

  n: number;
}`)
  })

  test('a shape that holds itself is named, also when it is the action itself', () => {
    const Menu = z.object({ title: z.string(), get items() { return z.array(Menu) } })
    expect(shapesOf({ ShowMenu: defineAction('show_menu', Menu) })).toContain('  items: ShowMenu[];')
    const Named = z.object({ title: z.string(), get items() { return z.array(Named) } }).meta({ id: 'Named' })
    expect(shapesOf({ ShowNamed: defineAction('show_named', Named) })).toContain('  items: ShowNamed[];')
    expect(() => typesOf({ Show: defineAction('show', z.object({ menu: Menu })) }))
      .toThrow("Show: a shape that holds itself needs a name; in zod: .meta({ id: 'Node' })")
  })
})

describe('names', () => {
  test('come from the exports, in the order of declaration', () => {
    const B = defineAction('b', z.object({}))
    const A = defineAction('a', z.object({}))
    const C = defineEvent('c', z.object({}))
    const { actions, events } = definitionsIn({ A, B, C, Same: A, other: { command: 'x' }, nothing: null })
    expect(actions.map(({ name, wire }) => [name, wire])).toEqual([['B', 'b'], ['A', 'a']])
    expect(events.map(({ name }) => name)).toEqual(['C'])
  })

  test('come from the wire name when the export has none', () => {
    const One = defineAction('show_the-table', z.object({}))
    const Two = defineAction('two', z.object({}))
    expect(definitionsIn({ default: One, 'no name': Two }).actions.map(({ name }) => name)).toEqual(['ShowTheTable', 'Two'])
    expect(definitionsIn({ default: One, Real: One }).actions.map(({ name }) => name)).toEqual(['Real'])
    expect(() => definitionsIn({ default: defineAction('2', z.object({})) })).toThrow(/export '2' under a name/)
  })

  test('mean one shape each', () => {
    const fixed = (name: string, x: string) => {
      const jsonSchema = { input: () => json(x), output: () => json(x) }
      return { name, wire: name, schema: { '~standard': { version: 1, vendor: 'v', validate: () => ({ value: 1 }), jsonSchema } } as Schema }
    }
    const json = (x: string) => ({
      type: 'object', properties: { a: { $ref: '#/$defs/Shape' } }, $defs: { Shape: { type: 'object', properties: { [x]: {} } } },
    })
    expect(() => render([fixed('A', 'x'), fixed('B', 'y')], [], NAMES)).toThrow('two different shapes are called Shape')
    expect(() => render([fixed('A', 'x'), fixed('Shape', 'x')], [], NAMES)).toThrow('two different shapes are called Shape')
    expect(render([fixed('A', 'x'), fixed('B', 'x')], [], NAMES).split('export interface Shape {')).toHaveLength(2)
  })
})

describe('a shape that both directions use', () => {
  const both = (id: string, row: z.ZodType) => {
    const shape = row.meta({ id })
    return () => shapesOf({
      Show: defineAction('show', z.object({ row: shape })), Picked: defineEvent('picked', z.object({ row: shape })),
    })
  }
  test('must take from the app what an action sends to it', () => {
    expect(both('Both1', z.object({ note: z.string().optional() }))).toThrow(
      "an action sends Both1 with 'note' as string | null, and an event does not take that.",
    )
    expect(both('Both2', z.enum(['1']).transform(Number).pipe(z.literal(1)))).toThrow(/^an action sends Both2 as 1, and an event takes '1'/)
  })
  test('and is written whole', () => {
    expect(both('Both3', z.object({ note: z.string().nullish(), n: z.int().default(1) }))()).toContain(
      'export interface Both3 {\n  note: string | null;\n\n  n: number;\n}',
    )
  })
})

test('all that is written compiles, and the helpers do what they say', async () => {
  const folder = temporaryFolder()
  for (const name of ['screen', 'rev1', 'rev2', 'rev3', 'tags']) {
    writeFileSync(join(folder, `${name}.ts`), (await voqalize('types', join(FIXTURES, `${name}.ts`))).stdout)
  }
  writeFileSync(join(folder, 'use.ts'), `
import { asUiAction, sendAppEvent, unhandledUiAction, type UiAction } from './screen.ts'
export function show(action: UiAction): string {
  switch (action.command) {
    case 'show_table': return action.payload.caption ?? action.payload.rows[0]!.label
    case 'open_url': return action.payload.url
    case 'close_it': return ''
    default: return unhandledUiAction(action)
  }
}
sendAppEvent((event, payload) => console.log(event, JSON.stringify(payload)), { event: 'row_picked', payload: { row: { label: 'l', amount: 1, count: 1 }, index: 0 } })
sendAppEvent(null, { event: 'ping', payload: {} })
console.log(asUiAction('nope', {}), asUiAction('open_url', { url: 'u', new_tab: true })?.command)
`)
  const compilerOptions = {
    noEmit: true, strict: true, noUncheckedIndexedAccess: true, allowImportingTsExtensions: true,
    module: 'nodenext', target: 'es2024', lib: ['es2024', 'dom'], types: [],
  }
  writeFileSync(join(folder, 'package.json'), '{ "type": "module" }')
  writeFileSync(join(folder, 'tsconfig.json'), JSON.stringify({ compilerOptions }))
  const tsc = spawnSync(process.execPath, [join(REPO_ROOT, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', folder], { encoding: 'utf8' })
  expect(tsc.stdout).toBe('')
  expect(execFileSync(process.execPath, [join(folder, 'use.ts')], { encoding: 'utf8' }))
    .toBe('row_picked {"row":{"label":"l","amount":1,"count":1},"index":0}\nnull open_url\n')
}, 60_000)

describe('the command', () => {
  test('gives the help of each command from the table', async () => {
    const top = await voqalize('--help')
    expect(top.code).toBe(0)
    expect(top.stdout).toMatch(/^usage: voqalize \[options\] <command>\n/)
    for (const word of ['types', 'stage', 'conformance']) expect(top.stdout).toContain(`\n  ${word} `)
    for (const { path, flags = [] } of COMMANDS) {
      const { code, stdout } = await voqalize(...path.split(' ').filter(Boolean), '-h')
      expect(code).toBe(0)
      for (const flag of flags) expect(stdout).toContain(flag.names.join(', '))
    }
  })

  test.each([
    [[], 'usage: voqalize [options] <command>\nvoqalize: say which command: types, stage, conformance\n'],
    [['nope'], "usage: voqalize [options] <command>\nvoqalize: there is no command 'nope', only: types, stage, conformance\n"],
    [['stage'], 'usage: voqalize stage [options] <command>\nvoqalize stage: say which command: gen, check, schema\n'],
    [['types', 'a.ts', 'b.ts'], "usage: voqalize types [options] [module]\nvoqalize types: it does not take 'b.ts'\n"],
    [['stage', 'check'], 'usage: voqalize stage check [options] <spec> ...\nvoqalize stage check: <spec> is missing\n'],
    [['stage', 'check', 's.json', '--budget', '1.5'], "usage: voqalize stage check [options] <spec> ...\nvoqalize stage check: --budget takes a whole number, not '1.5'\n"],
  ])('says what is wrong with %j', async (argv, stderr) => {
    expect(await voqalize(...argv)).toEqual({ code: 2, stdout: '', stderr })
  })

  test('refuses an option it does not have, or one without its value', async () => {
    for (const argv of [['--nope'], ['--out'], ['--union-name=']]) {
      const { code, stderr } = await voqalize('types', 'x.ts', ...argv)
      expect(stderr).toMatch(argv[0] === '--union-name=' ? /no such file/ : /^usage: voqalize types/)
      expect(code).toBe(argv[0] === '--union-name=' ? 1 : 2)
    }
  })

  test('needs a module, or a spec and a place for its module', async () => {
    expect(await voqalize('types')).toMatchObject({ code: 1, stderr: 'voqalize types: name the module that declares your actions\n' })
    expect(await voqalize('types', '--scene', 's.json')).toEqual({ code: 1, stdout: '', stderr: 'voqalize types --scene: say where with -o\n' })
    expect(await voqalize('types', '--scene', 'none.json', '-o', 'x')).toEqual({ code: 1, stdout: '', stderr: 'voqalize stage: no spec at none.json\n' })
  })

  test('says why a module could not be loaded', async () => {
    const broken = join(temporaryFolder(), 'broken.mjs')
    writeFileSync(broken, "throw new Error('no key')\n")
    expect(await voqalize('types', broken)).toEqual({ code: 1, stdout: '', stderr: `voqalize types: cannot import ${broken}: no key\n` })
  })

  test('ends in a process of its own, though the module started something', () => {
    const folder = temporaryFolder()
    const module = join(folder, 'brain.ts')
    writeFileSync(module, `
import { z } from ${JSON.stringify(join(REPO_ROOT, 'node_modules', 'zod', 'index.js'))}
import { defineAction } from ${JSON.stringify(join(REPO_ROOT, 'src', 'index.ts'))}
setInterval(() => {}, 1000)
export const Big = defineAction('big', z.object(Object.fromEntries(Array.from({ length: 9000 }, (_, i) => ['f' + i, z.string()]))))
`)
    const { status, stdout, stderr } = spawnSync(process.execPath, [MAIN, 'types', relative(process.cwd(), module)], { encoding: 'utf8', timeout: 20_000 })
    expect([status, stderr]).toEqual([0, ''])
    expect(stdout).toContain('  f8999: string;')
    expect(stdout.endsWith('}\n')).toBe(true)
    expect(spawnSync(process.execPath, [MAIN], { encoding: 'utf8' }).status).toBe(2)
  }, 30_000)
})
