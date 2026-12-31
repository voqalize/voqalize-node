/**
 * `renderBrain`: the module for the brain's side. Python's is Python, so nothing here is held to it but the
 * spec, its hash and what the model is told. It must compile under this repo's settings and do its work.
 */
import { execFileSync } from 'node:child_process'
import { readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, test } from 'vitest'
import { REPO_ROOT } from '../../../parity/runners/bench.ts'
import { loadSpec, renderBrain, type MoveSet, type StageSpec } from '../../../src/stage/index.ts'
import { temporaryFolder } from '../../support/cli.ts'
import { SHOP, shop, SHOW, small, type Document } from '../../support/stage-spec.ts'

const SPECS = join(REPO_ROOT, 'parity/stage/specs')
const STAGE = join(REPO_ROOT, 'src/stage/index.ts')
const render = (document: Document | string): string => renderBrain(loadSpec(document), { source: 's.json', command: 'voqalize stage gen s.json --brain s.ts' })

/** What the compiler of this repo says about these files, where the package's name means `src/`. */
function compile(files: Readonly<Record<string, string>>): string {
  const folder = temporaryFolder()
  for (const [name, text] of Object.entries(files)) writeFileSync(join(folder, name), text)
  writeFileSync(join(folder, 'tsconfig.json'), JSON.stringify({
    extends: join(REPO_ROOT, 'tsconfig.base.json'),
    compilerOptions: { noEmit: true, typeRoots: [join(REPO_ROOT, 'node_modules/@types')], paths: { '@voqalize/agent-sdk/stage': [STAGE] } },
    include: ['*.ts'],
  }))
  writeFileSync(join(folder, 'package.json'), '{"type": "module"}')
  try {
    execFileSync(process.execPath, [join(REPO_ROOT, 'node_modules/typescript/bin/tsc'), '-p', folder], { encoding: 'utf8' })
    return ''
  } catch (error) {
    return (error as { stdout: string }).stdout
  }
}

test('the module of every spec compiles', () => {
  const files = readdirSync(SPECS).map((name) => [name.replace('.json', '.ts'), render(join(SPECS, name))])
  expect(files.length).toBeGreaterThan(20)
  expect(compile(Object.fromEntries(files))).toBe('')
}, 60_000)

test('odd text in a spec breaks nothing in the module', () => {
  const odd = 'a */ b `${x}` \\ "q" \u2028 // \r\n * /** é 🛒'
  const document = small({
    moves: [{ id: 'constructor', class: 'look', doc: odd, notes: [odd], args: [
      { name: 'class', doc: odd, enum: ['"', '\\', '\n', '*/'], default: odd },
      { name: 'constructor', type: 'array', items: { type: 'integer' } },
      { name: 'none', enum: [] },
    ] }],
    slices: [{ id: 'cart', doc: odd, fields: [] }],
  })
  const use = `import { send, SLICE_HELP, type MoveArgs } from './odd.ts'\nexport const x: MoveArgs['constructor'] = { constructor: [1], none: 'x' }\nexport { send, SLICE_HELP }\n`
  expect(compile({ 'odd.ts': render(document), 'use.ts': use })).toBe('')
}, 60_000)

test('the compiler checks the arguments of a move', () => {
  const use = (line: string): string => `import type { Stage } from '@voqalize/agent-sdk/stage'
import { send, type MoveArgs, type SliceId } from './shop.ts'
export function use(stage: Stage, slice: SliceId): unknown { return ${line} }
`
  const good = [
    "send(stage, 'shop.filter', { category_path: '/s' })",
    "send(stage, 'shop.filter', { category_path: '/s', color: ['red'], sort: 'price_asc', qty: 2 }, { when: 'quiet', queue: false })",
    "send(stage, 'shop.filter', { category_path: '/s', color: null })",
    "stage.send('shop.filter', { category_path: '/s' } satisfies MoveArgs['shop.filter'])",
    "send(stage, 'shop.checkout', {})",
    "slice === 'cart'",
  ]
  const bad = [
    "send(stage, 'shop.filter', {})",
    "send(stage, 'shop.filter', { category_path: '/s', sort: 'cheapest' })",
    "send(stage, 'shop.filter', { category_path: '/s', qty: null })",
    "send(stage, 'shop.filter', { category_path: '/s', surprise: 1 })",
    "send(stage, 'shop.nope', {})",
    "send(stage, 'shop.checkout', { a: 1 })",
    "slice === 'listing'",
  ]
  const module = render(shop({ slices: [{ id: 'cart', fields: [] }] }))
  const files = [...good, ...bad].map((line, i) => [`${i < good.length ? 'good' : 'bad'}${i}.ts`, use(line)])
  const said = compile({ 'shop.ts': module, ...Object.fromEntries(files) })
  const wrong = new Set(Array.from(said.matchAll(/^\S*?(\w+\.ts)\(/gm), ([, name]) => name))
  expect([...wrong].sort()).toEqual(bad.map((_, i) => `bad${good.length + i}.ts`).sort())
}, 60_000)

test('the module holds the spec, its hash, its moves and its lines', async () => {
  const text = '{"stage": 1, "id": "shop", "moves": [{"id": "m", "verb": "ring", "class": "look", "say": "{ring} it\'s \\"x\\"", "args": [{"name": "x", "default": 1.0}]}], "slices": [{"id": "cart", "doc": "the cart", "fields": []}, {"id": "view", "fields": []}]}'
  const path = join(temporaryFolder(), 'moves.ts')
  writeFileSync(path, render(text).replace('@voqalize/agent-sdk/stage', pathToFileURL(STAGE).href))
  const made = (await import(/* @vite-ignore */ path)) as {
    SPEC: StageSpec; SPEC_SHA256: string; MOVES: MoveSet; PROMPT_LINES: string[]; SLICE_IDS: string[]; SLICE_HELP: string
    send: (...args: unknown[]) => unknown
  }
  const spec = loadSpec(text)
  expect([made.SPEC.sha256, made.SPEC_SHA256]).toEqual([spec.sha256, spec.sha256])
  expect(made.SPEC.canonical()).toBe(spec.canonical())
  expect([...made.MOVES]).toEqual([...spec.moveSet()])
  expect(made.PROMPT_LINES).toEqual(spec.promptLines())
  expect(made.SLICE_IDS).toEqual(['cart', 'view'])
  // What Python's ReadRequest tells the model.
  expect(made.SLICE_HELP).toBe('Which part of their screen to read. cart: the cart; view.')
  const calls: unknown[][] = []
  expect(made.send({ send: (...args: unknown[]) => { calls.push(args); return 'c1' } }, 'm', { x: 1 }, { queue: false })).toBe('c1')
  expect(calls).toEqual([['m', { x: 1 }, { queue: false }]])
})

test('it is readable', () => {
  expect(render(SHOP)).toContain(`
/** The arguments of each move, by its id. */
export interface MoveArgs {
  readonly "core.show": {
    /** A heading, as the page writes it: "Rooms". */
    readonly target: string;
  };
  /**
   * Filter a listing.
   * Note 1: why it is so.
   */
  readonly "shop.filter": {
    readonly category_path: string;
    readonly color?: readonly string[] | null;
    readonly sort?: "price_asc" | "price_desc" | null;
    /** When left out: 1. */
    readonly qty?: number;
  };
  readonly "shop.checkout": Readonly<Record<string, never>>;
}
`)
  // A word that Python cannot call a field, and Node can.
  expect(render(shop({ moves: [{ ...SHOW, args: [{ name: 'from' }] }] }))).toContain('    readonly from: string;')
})
