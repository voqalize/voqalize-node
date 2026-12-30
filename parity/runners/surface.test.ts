import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { REPO_ROOT, RESULTS_DIR } from './bench.ts'
import { listCli, type CliCommand } from './surface-cli.ts'
import { listSurface, renderSurface, SurfaceError, type Surface, type SurfaceItem } from './surface-lister.ts'

const fixture = (name: string) => join(REPO_ROOT, 'test', 'fixtures', `surface-${name}`)
const problemsOf = async (name: string): Promise<readonly string[]> => {
  try {
    await listSurface(fixture(name))
  } catch (error) {
    if (error instanceof SurfaceError) return error.problems
    throw error
  }
  return []
}

describe('the fixture package', () => {
  let surface: Surface
  const item = (id: string): SurfaceItem => {
    const found = surface.items.find((each) => each.id === id)
    if (found === undefined) throw new Error(`${id} is not listed`)
    return found
  }
  const ids = (parent: string) => surface.items.filter((each) => each.parent === parent).map((each) => each.id.slice(parent.length + 1))
  beforeAll(async () => {
    surface = (await listSurface(fixture('basic'))).surface
  })

  test('one module per entry point, with no parent; package.json itself is not one', () => {
    expect(surface.items.filter((each) => each.kind === 'module')).toEqual(
      ['voqalize', 'voqalize/extra', 'voqalize/wire'].map((id) => ({ id, kind: 'module', parent: null, signature: '' })),
    )
  })

  test('a name on two entry points has one id: the root, else the folder that holds it', () => {
    expect(item('voqalize.Color').aliases).toEqual(['voqalize/extra.Colour', 'voqalize/wire.Color'])
    expect(item('voqalize/wire.Codec').aliases).toEqual(['voqalize/extra.Codec'])
    expect(ids('voqalize/extra')).toEqual([])
  })

  test('a name exported under another name is listed as the customer writes it', () => {
    expect(item('voqalize.publicName')).toMatchObject({ kind: 'constant', value: '"x"' })
    expect(ids('voqalize')).not.toContain('renamed')
  })

  test('an `as const` object and a type of its name are one enum', () => {
    expect(item('voqalize.Color')).toMatchObject({ kind: 'enum', signature: 'enum(string)' })
    expect(item('voqalize.Color.DARK_BLUE')).toEqual({
      id: 'voqalize.Color.DARK_BLUE', kind: 'enum_value', parent: 'voqalize.Color', signature: '', value: '"dark-blue"',
    })
  })

  test('a value and a type of one name that are not an enum are one item, with the members of the type', () => {
    expect(item('voqalize.Cue')).toMatchObject({ kind: 'function', signature: '(verb: string) => Cue; type: interface' })
    expect(item('voqalize.Unit')).toMatchObject({ kind: 'interface', signature: 'interface; value: Unit' })
    expect(ids('voqalize.Unit')).toEqual(['name'])
    expect(ids('voqalize.Cue')).toEqual(['verb'])
  })

  test('a function and a type of one name are one item too, and its fields are stubs while the function is', () => {
    expect(item('voqalize.Panel')).toMatchObject({
      kind: 'function', signature: "(foo: number, bar?: string) => Panel {bar = 'b'}; type: interface",
    })
    expect(ids('voqalize.Panel')).toEqual(['bar', 'foo'])
    expect(item('voqalize.Panel.foo')).toEqual({
      id: 'voqalize.Panel.foo', kind: 'field', parent: 'voqalize.Panel', signature: 'number [readonly]',
    })
    expect(item('voqalize.Later.when')).toMatchObject({ kind: 'field', stub: true })
    expect(item('voqalize.Pair')).toMatchObject({
      kind: 'function', signature: '(a: number) => Pair; type: = readonly [number, number]',
    })
  })

  test('overloads: every public signature, and not the implementation\'s', () => {
    expect(item('voqalize.pick').signature).toBe(
      '(value: string) => string & (value: number, base?: number | undefined) => number {base = 10}',
    )
  })

  test('generics and defaults', () => {
    expect(item('voqalize.declared').signature).toBe('<T extends object>(value: T, limit?: number) => Promise<T> {limit = 5}')
    expect(item('voqalize.Base').signature).toBe(
      'abstract class<M, R extends object = object> extends Root (readonlyOptions: Options, size?: number) {size = 4}',
    )
    expect(item('voqalize.Child.callback').signature).toBe('((value: string) => void) | undefined')
  })

  test('a function in a const is a function; other consts are constants', () => {
    expect(item('voqalize.double')).toMatchObject({ kind: 'function', signature: '(n: number) => number' })
    expect(item('voqalize.LIMIT')).toMatchObject({ kind: 'constant', value: '220' })
    expect(item('voqalize.TABLE')).toMatchObject({ kind: 'constant', signature: 'Readonly<Record<string, number>>' })
  })

  test('plain data is recorded as Python records it: sets sorted, kits by their contents, never a path', () => {
    const value = (name: string) => item(`voqalize.${name}`).value
    expect(JSON.parse(value('TABLE')!)).toEqual({ a: 1 })
    expect(value('SIDES')).toBe('{"brain": [], "page": ["a", "b"]}') // the text counts: the judge compares it
    expect(JSON.parse(value('DATA')!)).toEqual([1.5, 'é'])
    expect(JSON.parse(value('KITS')!)).toEqual({
      one: { sha256: createHash('sha256').update('{"id": "one", "version": "1.0.0"}\n').digest('hex'), version: '1.0.0' },
    })
    expect(value('FOLDER')).toBeUndefined()
    // Python writes `Policy(retries=0)` here, with names that Node does not have.
    expect(value('OBJECTS')).toBeUndefined()
  })

  test('accessors are attributes, and say whether they can be set', () => {
    expect(item('voqalize.Base.tools')).toMatchObject({ kind: 'attribute', signature: 'readonly string[] [readonly]' })
    expect(item('voqalize.Base.instruction')).toMatchObject({ kind: 'attribute', signature: 'string' })
  })

  test('static members', () => {
    expect(item('voqalize.Choice.NONE')).toMatchObject({ kind: 'constant', signature: 'Choice [static, readonly]' })
    expect(item('voqalize.Choice.only')).toMatchObject({ kind: 'method', signature: '(name: string) => Choice [static]' })
    expect(item('voqalize.Choice').signature).toBe('class (private constructor)')
  })

  test('protected and abstract members are listed; private and @internal ones are not', () => {
    expect(item('voqalize.Base.provider').signature).toBe('(text: string, times?: number) => string {times = 2} [protected]')
    expect(item('voqalize.Base.hook').signature).toBe('(value: M) => R [abstract]')
    expect(ids('voqalize.Base')).toEqual([
      '[Symbol.iterator]', '[kind]', 'callback', 'count', 'hook', 'inherited', 'instruction', 'nickname', 'provider', 'todo', 'tools', 'type',
    ])
    expect(ids('voqalize')).not.toEqual(expect.arrayContaining([expect.stringMatching(/hidden/i)]))
  })

  test('members of the SDK\'s own bases are listed on the subclass, those of the language are not', () => {
    expect(ids('voqalize.Child')).toEqual(ids('voqalize.Base'))
    expect(item('voqalize.Child.inherited').kind).toBe('method')
    expect(ids('voqalize.Doc')).toEqual(['close', 'color', 'onSave', 'pages', 'save', 'title'])
  })

  test('an error is an exception, with its name as its value', () => {
    expect(item('voqalize.Oops')).toMatchObject({ kind: 'exception', value: 'name=Oops' })
    expect(ids('voqalize.Oops')).toEqual(['code'])
  })

  test('symbol keys are named as they are written', () => {
    expect(item('voqalize.Base.[Symbol.iterator]').kind).toBe('method')
    expect(item('voqalize.Base.[kind]').kind).toBe('attribute')
  })

  test('optional members do not repeat `undefined`, and keep `null`', () => {
    expect(item('voqalize.Doc.color').signature).toBe('Color | null [optional, readonly]')
    expect(item('voqalize.Doc.onSave').signature).toBe('(path: string) => void [optional]')
  })

  test('types, and the unnamed signatures of an interface', () => {
    expect(item('voqalize.Items')).toMatchObject({ kind: 'type', signature: '= Doc | readonly Doc[]' })
    expect(item('voqalize.Lookup').signature).toBe(
      'interface { (key: string) => number; new (size: number) => Lookup; [string]: unknown }',
    )
  })

  test('stubs: a body that calls notImplemented, wherever the name shows up', () => {
    expect(surface.items.filter((each) => each.stub === true).map((each) => each.id)).toEqual([
      'cli:voqalize stage', 'cli:voqalize stage gen', 'cli:voqalize stage gen --ts', 'cli:voqalize stage gen <spec>',
      'voqalize.Base.todo', 'voqalize.Base.tools',
      'voqalize.Child.tools', // inherited; Child.todo has a body of its own
      'voqalize.Doc.pages', 'voqalize.Doc.save', // no body in an interface: DocImpl's say so
      'voqalize.Later', 'voqalize.Later.when', 'voqalize.declared',
    ])
  })

  test('the file is sorted, the same every time, names no path of this machine, and ends with a newline', async () => {
    const text = renderSurface(surface)
    expect(renderSurface((await listSurface(fixture('basic'))).surface)).toBe(text)
    const order = surface.items.map((each) => each.id)
    expect(order).toEqual([...order].sort())
    expect(text).not.toContain(REPO_ROOT)
    expect(text).not.toContain('import(')
    expect(text).toMatch(/^\{\n {2}"language": "node",\n {2}"source": "surface-basic",\n {2}"items": \[\n/)
    expect(text.endsWith(']\n}\n')).toBe(true)
  })
})

describe('what is published', () => {
  const folders: string[] = []
  afterAll(() => {
    for (const folder of folders) rmSync(folder, { recursive: true })
  })
  /** The list as the built `.d.ts` files give it. */
  const fromDeclarations = async (packageDir: string): Promise<readonly SurfaceItem[]> => {
    mkdirSync(RESULTS_DIR, { recursive: true })
    const out = mkdtempSync(join(RESULTS_DIR, 'surface-'))
    folders.push(out)
    execFileSync(process.execPath, [
      join(REPO_ROOT, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', join(packageDir, 'tsconfig.build.json'),
      '--emitDeclarationOnly', '--declarationMap', 'false', '--outDir', out,
    ])
    writeFileSync(join(out, 'tsconfig.json'), JSON.stringify({
      extends: join(REPO_ROOT, 'tsconfig.base.json'), compilerOptions: { noEmit: true }, exclude: [],
      // The names of the browser that @google/genai needs: src/ declares them for our compiler only.
      include: ['.', join(REPO_ROOT, 'src', 'gemini', 'dom-globals.d.ts')],
    }))
    return (await listSurface(packageDir, { declarations: out, allowMissing: true, typesOnly: true })).surface.items
  }
  /** Without what only a body can say, and with one spelling for a parameter that has a default:
   * `limit?: number` in the source is `limit?: number | undefined` once built. */
  const comparable = (items: readonly SurfaceItem[]) => items.map(({ stub: _, signature, ...rest }) => ({
    ...rest, signature: signature.replace(/ \{\w+ = (?:[^{}]|\{\})*\}/, '').replaceAll(/ \| undefined(?=[,)])/g, ''),
  }))

  test.each([['the fixture', fixture('basic')], ['this package', REPO_ROOT]])(
    '%s: the .d.ts files say the same as src/', async (_, folder) => {
      const source = (await listSurface(folder, { allowMissing: true, typesOnly: true })).surface.items
      expect(comparable(await fromDeclarations(folder))).toEqual(comparable(source))
    }, 60_000)
})

test('every public item whose type nobody can name is reported', async () => {
  expect((await problemsOf('leaks')).map((problem) => problem.replace(', which no entry point exports', ''))).toEqual([
    'voqalize.Built: its type needs Secret',
    'voqalize.Finder: its type needs Secret',
    'voqalize.Hidden: exported by name, and @internal',
    'voqalize.Holder.alias: its type needs SecretAlias',
    'voqalize.Holder.method: its type needs Internal (it is @internal)',
    'voqalize.Holder: its type needs Secret',
    'voqalize.constant: its type needs Secret',
    'voqalize.returnsInferred: its type needs Secret',
    'voqalize.takes: its type needs Secret',
  ])
})

test('an entry point that is not there fails, unless it is allowed for now', async () => {
  const wanted = ['voqalize/wire: package.json exports it, and src/wire/index.ts does not exist']
  expect(await problemsOf('missing')).toEqual(wanted)
  const { surface, missing } = await listSurface(fixture('missing'), { allowMissing: true })
  expect(missing).toEqual(wanted)
  expect(surface.items.map((item) => item.id)).toEqual(['voqalize', 'voqalize.here'])
})

describe('the command table', () => {
  const root: CliCommand = { path: '', help: 'Tools. And more.' }

  test('ids, parents, signatures and the first sentence of the help', async () => {
    const { surface } = await listSurface(fixture('basic'))
    expect(surface.items.filter((item) => item.id.startsWith('cli:')).map((item) => [item.id, item.parent, item.signature, item.value])).toEqual([
      ['cli:voqalize', null, '', 'Developer tools.'],
      ['cli:voqalize check', 'cli:voqalize', '', 'lint'],
      ['cli:voqalize check --budget', 'cli:voqalize check', 'names=--budget type=int default=800', 'tokens'],
      ['cli:voqalize check --out', 'cli:voqalize check', 'names=-o,--out type=string default=""', 'file to write'],
      ['cli:voqalize check --strict', 'cli:voqalize check', 'names=--strict type=bool default=false', 'fail on a warning too'],
      ['cli:voqalize check --timeout', 'cli:voqalize check', 'names=--timeout type=float64 default=5.0', 'seconds'],
      ['cli:voqalize check --union-name', 'cli:voqalize check', 'names=--union-name type=string default="UiAction"', 'a name'],
      ['cli:voqalize check <spec>', 'cli:voqalize check', 'nargs=+', 'paths'],
      ['cli:voqalize stage', 'cli:voqalize', '', 'Stage tools'],
      ['cli:voqalize stage gen', 'cli:voqalize stage', '', 'write a spec out'],
      ['cli:voqalize stage gen --ts', 'cli:voqalize stage gen', 'names=--ts type=string default=""', "the page's scene"],
      ['cli:voqalize stage gen <spec>', 'cli:voqalize stage gen', '', 'path to the spec (JSON)'],
    ])
  })

  test('an option that is refused for now is a stub, and its command is not', () => {
    const flag = { names: ['--later'], type: 'string', help: 'x' } as const
    const command: CliCommand = { path: 'a', help: 'x', run: () => 0, flags: [{ ...flag, pending: 2 }, { ...flag, names: ['--now'] }] }
    expect(listCli('b', [root, command]).filter((item) => item.stub).map((item) => item.id)).toEqual(['cli:b a --later'])
  })

  test.each<[string, CliCommand[], RegExp]>([
    ['no root', [{ path: 'x', help: 'x' }], /no entry of its own/],
    ['a command twice', [root, root], /twice/],
    ['no parent', [root, { path: 'a b', help: 'x' }], /no entry for its parent "a"/],
    ['no help', [root, { path: 'a', help: '' }], /no help text/],
    ['a flag twice', [{ ...root, flags: [1, 2].map(() => ({ names: ['--x'], type: 'boolean', help: 'x' })) }], /declares --x twice/],
    ['a bad name', [{ ...root, flags: [{ names: ['x'], type: 'boolean', help: 'x' }] }], /bad name: x/],
    ['a bad default', [{ ...root, flags: [{ names: ['--x'], type: 'integer', default: 1.5, help: 'x' }] }], /not a integer: 1.5/],
  ])('refuses %s', (_, commands, message) => {
    expect(() => listCli('voqalize', commands)).toThrow(message)
  })
})
