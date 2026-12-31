/**
 * Lists the public interface of a package: everything its `exports` let a customer import, and its
 * command's flags. Read from `src/`, not from `dist/*.d.ts`: only the source has the function bodies
 * (which say what is still a stub) and the default values. `surface.test.ts` proves that the built
 * `.d.ts` files list the same names, kinds and types, `stripInternal` included.
 */
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { API, SignatureKind, SymbolFlags, TypeFlags, TypeFormatFlags } from 'typescript/sync'
import type { Checker, Signature, Symbol as TsSymbol, Type } from 'typescript/sync'
import {
  isCallExpression, isClassDeclaration, isComputedPropertyName, isExpressionWithTypeArguments, isIdentifier,
  isImportTypeNode, isInterfaceDeclaration, isTypeAliasDeclaration, isTypeQueryNode, isTypeReferenceNode,
} from 'typescript/ast/is'
import { ModifierFlags, SyntaxKind } from 'typescript/ast'
import type {
  ClassDeclaration, ComputedPropertyName, Expression, HeritageClause, InterfaceDeclaration, Node,
  ParameterDeclaration, TypeNode, TypeParameterDeclaration,
} from 'typescript/ast'
import { listCli, type CliCommand } from './surface-cli.ts'

export type SurfaceKind =
  | 'module' | 'class' | 'interface' | 'function' | 'method' | 'field' | 'attribute' | 'constant'
  | 'enum' | 'enum_value' | 'exception' | 'type' | 'cli_command' | 'cli_flag'

/** One item of "Surface JSON" (`CONTRACT.md`), plus `stub`. */
export interface SurfaceItem {
  readonly id: string
  readonly kind: SurfaceKind
  readonly parent: string | null
  readonly signature: string
  readonly value?: string
  readonly aliases?: readonly string[]
  readonly stub?: true
}

export interface Surface {
  readonly language: 'node'
  readonly source: string
  readonly items: readonly SurfaceItem[]
}

export interface ListOptions {
  /** Skip what `package.json` names and `src/` does not have yet, and report it, instead of failing. */
  readonly allowMissing?: boolean
  /** List the built declarations in this folder instead of `src/`. For the test that compares both. */
  readonly declarations?: string
  /** Leave out the values that only running the module gives. Declarations have none to run. */
  readonly typesOnly?: boolean
}

/** Everything wrong with the interface, at once. */
export class SurfaceError extends Error {
  readonly problems: readonly string[]
  constructor(problems: readonly string[]) {
    super(`the interface cannot be listed:\n${problems.map((problem) => `  ${problem}`).join('\n')}`)
    this.problems = problems
  }
}

/** The declarations' own AST node type: a declaration with the parts this file looks at. */
type Decl = Node & {
  readonly name?: Node
  readonly type?: TypeNode
  readonly parameters?: readonly ParameterDeclaration[]
  readonly typeParameters?: readonly TypeParameterDeclaration[]
  readonly heritageClauses?: readonly HeritageClause[]
  readonly members?: readonly Decl[]
  readonly body?: Node
  readonly initializer?: Expression
  readonly modifiers?: readonly Node[]
}

const ROOT_ID = 'voqalize'
const FORMAT =
  TypeFormatFlags.NoTruncation | TypeFormatFlags.UseAliasDefinedOutsideCurrentScope |
  TypeFormatFlags.UseSingleQuotesForStringLiteralType | TypeFormatFlags.WriteArrowStyleSignature

interface EntryPoint {
  readonly id: string
  readonly file: string
  /** The folder whose files belong to this entry point: `src/wire/` for `./wire`. */
  readonly folder: string
}

export async function listSurface(packageDir: string, options: ListOptions = {}): Promise<{ surface: Surface; missing: string[] }> {
  const root = resolve(packageDir)
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
    name: string
    bin?: Record<string, string>
    exports: Record<string, string | { types?: string }>
  }
  const sourceDir = options.declarations ?? join(root, 'src')
  const missing: string[] = []
  const entries = entryPoints(manifest.exports, sourceDir, options.declarations !== undefined).filter((entry) => {
    if (existsSync(entry.file)) return true
    missing.push(`${entry.id}: package.json exports it, and ${relative(root, entry.file)} does not exist`)
    return false
  })

  const items = listModules(root, sourceDir, entries, options)
  if (options.typesOnly !== true) await addValues(items, entries)
  const commands = join(root, 'src', 'cli', 'commands.ts')
  for (const bin of Object.keys(manifest.bin ?? {})) {
    if (!existsSync(commands)) {
      missing.push(`cli:${bin}: package.json has the command, and src/cli/commands.ts does not exist`)
      continue
    }
    const module = (await import(pathToFileURL(commands).href)) as { COMMANDS?: readonly CliCommand[] }
    if (module.COMMANDS === undefined) throw new SurfaceError(['src/cli/commands.ts exports no COMMANDS'])
    items.push(...listCli(bin, module.COMMANDS))
  }

  const problems = options.allowMissing === true ? [] : [...missing]
  const seen = new Set<string>()
  for (const { id } of items) {
    if (seen.has(id)) problems.push(`${id}: two public things have this id (a static and an instance member of one name?)`)
    seen.add(id)
  }
  if (items.length === 0) problems.push('nothing is exported')
  if (problems.length > 0) throw new SurfaceError(problems)
  items.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  // No version: a release would otherwise change this committed file.
  return { surface: { language: 'node', source: manifest.name, items }, missing }
}

/** Records the values that the types do not hold: `Lister.list` marked these constants with ''. */
async function addValues(items: SurfaceItem[], entries: readonly EntryPoint[]): Promise<void> {
  for (const [index, item] of items.entries()) {
    if (item.value !== '') continue
    const entry = entries.find(({ id }) => id === item.parent)!
    const module = (await import(pathToFileURL(entry.file).href)) as Readonly<Record<string, unknown>>
    const value = dataOf(module[item.id.slice(entry.id.length + 1)])
    const { value: _, ...rest } = item
    items[index] = value === undefined ? rest : { ...rest, value: jsonText(value) }
  }
}

/** JSON as Python's list writes it, since the judge compares the text: sorted keys, and spaces. */
function jsonText(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(jsonText).join(', ')}]`
  if (typeof value !== 'object' || value === null) return JSON.stringify(value)
  const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))
  return `{${entries.map(([key, each]) => `${JSON.stringify(key)}: ${jsonText(each)}`).join(', ')}}`
}

const isReadOnlySet = (value: unknown): value is ReadonlySet<unknown> =>
  typeof value === 'object' && value !== null && 'isSubsetOf' in value && Symbol.iterator in value

/**
 * A constant as "Constant values" in `CONTRACT.md` wants it: a set as a sorted list, a folder of kits
 * by what is in it. Undefined for any other path, because a path differs from machine to machine.
 */
function dataOf(value: unknown): unknown {
  if (typeof value === 'string' && isAbsolute(value) && existsSync(value)) {
    const kits = readdirSync(value).filter((name) => name.endsWith('.json')).sort()
    return kits.length === 0 ? undefined : Object.fromEntries(kits.map((name) => {
      const bytes = readFileSync(join(value, name))
      const { version } = JSON.parse(bytes.toString('utf8')) as { version: string }
      return [name.slice(0, -'.json'.length), { sha256: createHash('sha256').update(bytes).digest('hex'), version }]
    }))
  }
  // A Set, or one of ours that cannot be changed.
  if (value instanceof Set || isReadOnlySet(value)) return [...value].map(dataOf).sort()
  if (Array.isArray(value)) return value.map(dataOf)
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, each]) => [key, dataOf(each)]))
  }
  return value
}

export const renderSurface = (surface: Surface) => `${JSON.stringify(surface, null, 2)}\n`

function entryPoints(exports: Record<string, string | { types?: string }>, sourceDir: string, built: boolean): EntryPoint[] {
  const entries: EntryPoint[] = []
  for (const [key, target] of Object.entries(exports)) {
    if (key === './package.json') continue
    const types = typeof target === 'string' ? undefined : target.types
    const path = /^\.\/dist\/(.+)\.d\.ts$/.exec(types ?? '')?.[1]
    if (path === undefined || key.includes('*')) {
      throw new SurfaceError([`package.json exports "${key}": expected {"types": "./dist/<path>.d.ts"}`])
    }
    const file = join(sourceDir, `${path}${built ? '.d.ts' : '.ts'}`)
    entries.push({
      id: key === '.' ? ROOT_ID : `${ROOT_ID}/${key.slice(2)}`,
      file,
      folder: path.endsWith('/index') ? join(sourceDir, path.slice(0, -'index'.length)) : file,
    })
  }
  return entries
}

/** One name some entry point exports, with every id it can be reached under. */
interface Exported {
  readonly symbol: TsSymbol
  readonly paths: { entry: EntryPoint; name: string }[]
}

function listModules(root: string, sourceDir: string, entries: readonly EntryPoint[], options: ListOptions): SurfaceItem[] {
  const config = options.declarations === undefined
    ? join(root, 'tsconfig.build.json')
    : join(options.declarations, 'tsconfig.json')
  using api = new API({ cwd: root })
  const project = api.createSnapshot({ openProjects: [config] }).getProjects()[0]
  if (project === undefined) throw new SurfaceError([`${config}: TypeScript opened no project`])
  const { program, checker } = project

  const diagnostics = [...program.getSyntacticDiagnostics(), ...program.getSemanticDiagnostics()]
  if (diagnostics.length > 0) {
    throw new SurfaceError(diagnostics.map((d) => `it does not compile: ${d.fileName === undefined ? '' : `${relative(root, d.fileName)}: `}${d.text}`))
  }

  const inSdk = (file: string) => file.startsWith(sourceDir + sep)
  const declsOf = (symbol: TsSymbol): Decl[] =>
    symbol.declarations.flatMap((handle) => {
      const node = handle.resolve(project) as Decl | undefined
      return node !== undefined && inSdk(node.getSourceFile().fileName) ? [node] : []
    })
  const target = (symbol: TsSymbol) => (symbol.flags & SymbolFlags.Alias) !== 0 ? checker.getAliasedSymbol(symbol) : symbol

  // Every exported name once, whichever entry points it can be imported from.
  const exported = new Map<number, Exported>()
  const problems: string[] = []
  for (const entry of entries) {
    const file = program.getSourceFile(entry.file)
    if (file === undefined) throw new SurfaceError([`${relative(root, entry.file)} is not part of ${relative(root, config)}`])
    const module = checker.getSymbolAtLocation(file)
    if (module === undefined) throw new SurfaceError([`${relative(root, entry.file)} is not a module: it exports nothing`])
    for (const found of checker.getExportsOfModule(module)) {
      const symbol = target(found)
      const decls = declsOf(symbol)
      if (decls.length > 0 && decls.every(isInternal)) {
        // The .d.ts would keep `export { X } from './x.ts'` after dropping X, and not compile.
        if (symbol !== found) problems.push(`${entry.id}.${found.name}: exported by name, and @internal`)
        continue
      }
      if ((symbol.flags & SymbolFlags.Module) !== 0) {
        throw new SurfaceError([`${entry.id}.${found.name}: a namespace export; export its names instead`])
      }
      const known = exported.get(symbol.id) ?? { symbol, paths: [] }
      known.paths.push({ entry, name: found.name })
      exported.set(symbol.id, known)
    }
  }

  const lister = new Lister({ checker, declsOf, target, exported, classes: implementations() })
  const items: SurfaceItem[] = entries.map((entry) => ({ id: entry.id, kind: 'module', parent: null, signature: '' }))
  for (const { symbol, paths } of exported.values()) items.push(...lister.list(symbol, paths))
  problems.push(...lister.leaks)
  if (problems.length > 0) throw new SurfaceError(problems.sort())
  return items

  /** The classes of `src/` that say they implement an interface, by the interface. */
  function implementations(): Map<number, TsSymbol[]> {
    const found = new Map<number, TsSymbol[]>()
    for (const name of program.getSourceFileNames()) {
      if (!inSdk(name)) continue
      program.getSourceFile(name)?.forEachChild((node) => {
        if (!isClassDeclaration(node) || node.name === undefined) return
        const owner = checker.getSymbolAtLocation(node.name)
        for (const clause of node.heritageClauses ?? []) {
          if (clause.token !== SyntaxKind.ImplementsKeyword || owner === undefined) continue
          for (const type of clause.types) {
            const symbol = checker.getSymbolAtLocation(isTypeReferenceNode(type) ? type.typeName : type.expression)
            if (symbol === undefined) continue
            const id = target(symbol).id
            found.set(id, [...(found.get(id) ?? []), owner])
          }
        }
      })
    }
    return found
  }
}

interface Context {
  readonly checker: Checker
  /** The declarations a symbol has in the SDK's own source. Empty for one of the language or a package. */
  readonly declsOf: (symbol: TsSymbol) => Decl[]
  readonly target: (symbol: TsSymbol) => TsSymbol
  readonly exported: ReadonlyMap<number, Exported>
  readonly classes: ReadonlyMap<number, readonly TsSymbol[]>
}

class Lister {
  readonly leaks = new Set<string>()
  readonly #cx: Context
  readonly #checker: Checker

  constructor(context: Context) {
    this.#cx = context
    this.#checker = context.checker
  }

  list(symbol: TsSymbol, paths: Exported['paths']): SurfaceItem[] {
    const decls = this.#cx.declsOf(symbol)
    const [first, ...others] = canonicalFirst(paths, decls[0]?.getSourceFile().fileName)
    const id = `${first.entry.id}.${first.name}`
    const aliases = others.map((path) => `${path.entry.id}.${path.name}`).sort()
    const top = (item: Omit<SurfaceItem, 'id' | 'parent'>): SurfaceItem => ({
      id, kind: item.kind, parent: first.entry.id, signature: item.signature,
      ...(item.value === undefined ? {} : { value: item.value }),
      ...(aliases.length === 0 ? {} : { aliases }),
      ...(item.stub === undefined ? {} : { stub: item.stub }),
    })
    const has = (flags: number) => (symbol.flags & flags) !== 0

    if (has(SymbolFlags.Class)) return this.#class(symbol, id, decls, top)
    if (has(SymbolFlags.Function)) {
      const value = {
        kind: 'function' as const, signature: this.#callable(id, this.#checker.getTypeOfSymbol(symbol), decls), ...stubOf(decls),
      }
      return has(SymbolFlags.TypeAlias | SymbolFlags.Interface) ? this.#both(symbol, id, decls, value, top) : [top(value)]
    }
    const variable = has(SymbolFlags.Variable) ? decls.filter((decl) => decl.kind === SyntaxKind.VariableDeclaration) : []
    if (variable.length > 0) {
      const type = this.#checker.getTypeOfSymbol(symbol)
      if (has(SymbolFlags.TypeAlias)) {
        const values = this.#enumValues(type)
        if (values !== undefined) {
          return [
            top({ kind: 'enum', signature: `enum(${[...new Set(values.map(([, value]) => typeof value))].sort().join(' | ')})` }),
            ...values.map(([name, value]): SurfaceItem => ({
              id: `${id}.${name}`, kind: 'enum_value', parent: id, signature: '', value: JSON.stringify(value),
            })),
          ]
        }
      }
      if (!has(SymbolFlags.TypeAlias | SymbolFlags.Interface)) return [top(this.#constant(id, type, variable))]
      return this.#both(symbol, id, decls, this.#constant(id, type, variable), top)
    }
    return this.#type(symbol, id, decls, top)
  }

  /**
   * A value and a type of one name: one item, and the members of the type under it. A function is
   * listed as the function, with the type behind its signature: the shared judge knows a stub by that
   * kind. Any other value is listed as the type. The value makes what the type describes, so while it
   * is a stub nothing fills the members, and they are stubs too.
   */
  #both(
    symbol: TsSymbol, id: string, decls: readonly Decl[], value: Omit<SurfaceItem, 'id' | 'parent'>,
    top: (item: Omit<SurfaceItem, 'id' | 'parent'>) => SurfaceItem,
  ): SurfaceItem[] {
    const stub = value.stub === undefined ? {} : { stub: value.stub }
    return this.#type(symbol, id, decls, (type) => top(value.kind === 'function'
      ? { ...value, signature: `${value.signature}; type: ${type.signature}` }
      : { ...type, signature: `${type.signature}; value: ${value.signature}`, ...stub },
    )).map((item) => ({ ...item, ...stub }))
  }

  #constant(id: string, type: Type, decls: readonly Decl[]): Omit<SurfaceItem, 'id' | 'parent'> {
    this.#check(id, decls)
    const callable = type.getCallSignatures().length > 0 && type.getProperties().length === 0 && type.getAliasSymbol() === undefined
    const signature = callable ? this.#callable(id, type, decls) : this.#text(type)
    const stub = stubOf(decls)
    const value = type.isLiteralType() ? { value: JSON.stringify(type.value) }
      : !callable && stub.stub === undefined && this.#isData(type) ? { value: '' } : {} // for addValues
    return { kind: callable ? 'function' : 'constant', signature, ...value, ...stub }
  }

  /**
   * Whether Python writes a value of this type as JSON too: text, numbers, and lists, sets and
   * dictionaries of them. An object of a named type it writes as `Policy(retries=0, …)`, with names
   * that Node does not have: such a constant gets no value here, and `surface-map.test.ts` compares it.
   */
  #isData(type: Type): boolean {
    if (type.isUnionType()) return type.getTypes().every((each) => this.#isData(each))
    const alias = type.getAliasSymbol()?.name
    if (alias === 'Readonly' || alias === 'Record') return type.getAliasTypeArguments().every((each) => this.#isData(each))
    const symbol = type.getSymbol()
    if (type.isTypeReference() && (this.#checker.isArrayType(type) || symbol?.name === 'ReadonlySet' || symbol?.name === 'Set')) {
      return this.#checker.getTypeArguments(type).every((each) => this.#isData(each))
    }
    return (type.flags & (TypeFlags.StringLike | TypeFlags.NumberLike | TypeFlags.BooleanLike | TypeFlags.Null)) !== 0
  }

  #enumValues(type: Type): [string, string | number][] | undefined {
    const values: [string, string | number][] = []
    for (const property of type.getProperties()) {
      const value = this.#checker.getTypeOfSymbol(property)
      if (!value.isStringLiteralType() && !value.isNumberLiteralType()) return undefined
      values.push([property.name, value.value])
    }
    return values.length === 0 ? undefined : values
  }

  #type(symbol: TsSymbol, id: string, decls: readonly Decl[], top: (item: Omit<SurfaceItem, 'id' | 'parent'>) => SurfaceItem): SurfaceItem[] {
    const alias = decls.find(isTypeAliasDeclaration)
    if (alias !== undefined) {
      this.#check(id, [alias])
      const type = this.#checker.getDeclaredTypeOfSymbol(symbol)
      return [top({ kind: 'type', signature: `${typeParameters(alias)}= ${this.#text(type, TypeFormatFlags.InTypeAlias)}`.trim() })]
    }
    const interfaces = decls.filter(isInterfaceDeclaration)
    // Something another package declares, let through as it is: its members are that package's business.
    if (interfaces.length === 0) return [top({ kind: 'type', signature: 'from another package' })]
    this.#check(id, interfaces)
    const type = this.#checker.getDeclaredTypeOfSymbol(symbol)
    const extras = [
      ...type.getCallSignatures().map((s) => this.#checker.signatureToString(s, undefined, FORMAT)),
      ...type.getConstructSignatures().map((s) => this.#checker.signatureToString(s, undefined, FORMAT)),
      ...type.getIndexInfos().map((info) => `[${this.#text(info.keyType)}]: ${this.#text(info.valueType)}`),
    ]
    const signature = `interface${typeParameters(interfaces[0])}${heritage(interfaces)}${extras.length === 0 ? '' : ` { ${extras.join('; ')} }`}`
    return [top({ kind: 'interface', signature }), ...this.#members(id, type, symbol, false)]
  }

  #class(symbol: TsSymbol, id: string, decls: readonly Decl[], top: (item: Omit<SurfaceItem, 'id' | 'parent'>) => SurfaceItem): SurfaceItem[] {
    const decl = decls.find(isClassDeclaration)
    const type = this.#checker.getDeclaredTypeOfSymbol(symbol)
    if (decl === undefined) return [top({ kind: 'class', signature: 'from another package' })]
    this.#check(id, [decl])
    const error = this.#isError(type)
    const name = error ? type.getProperty('name') : undefined
    const nameType = name === undefined || this.#cx.declsOf(name).length === 0 ? undefined : this.#checker.getTypeOfSymbol(name)
    const constructors = this.#constructors(symbol)
    const abstract = hasModifier(decl, ModifierFlags.Abstract) ? 'abstract ' : ''
    return [
      top({
        kind: error ? 'exception' : 'class',
        signature: `${abstract}class${typeParameters(decl)}${heritage([decl])} ${this.#construct(id, symbol, constructors)}`,
        ...(nameType?.isLiteralType() === true ? { value: `name=${String(nameType.value)}` } : {}),
        ...stubOf(constructors),
      }),
      ...this.#members(id, type, symbol, error),
      ...this.#statics(id, symbol),
    ]
  }

  /** The constructors a `new` of this class can reach: its own, or the nearest base's in the SDK. */
  #constructors(symbol: TsSymbol): Decl[] {
    const own = this.#cx.declsOf(symbol).filter(isClassDeclaration)
      .flatMap((decl) => (decl.members as readonly Decl[]).filter((member) => member.kind === SyntaxKind.Constructor && !isInternal(member)))
    if (own.length > 0) return own
    const base = this.#checker.getDeclaredTypeOfSymbol(symbol).getBaseTypes()?.[0]?.getSymbol()
    return base === undefined ? [] : this.#constructors(base)
  }

  #construct(id: string, symbol: TsSymbol, constructors: readonly Decl[]): string {
    if (constructors.some((decl) => hasModifier(decl, ModifierFlags.Private))) return '(private constructor)'
    const own = this.#cx.declsOf(symbol).flatMap((decl) => decl.members ?? []).filter((member) => member.kind === SyntaxKind.Constructor)
    if (own.length > 0 && own.every(isInternal)) return '(internal constructor)'
    this.#check(id, constructors)
    const signatures = this.#checker.getTypeOfSymbol(symbol).getConstructSignatures()
    const text = signatures.map((signature) => {
      const whole = this.#checker.signatureToString(signature, undefined, FORMAT)
      return whole.slice(whole.indexOf('('), whole.lastIndexOf(') => ') + 1)
    })
    return `${text.length === 0 ? '()' : text.join(' & ')}${defaults(constructors)}`
  }

  #members(id: string, type: Type, owner: TsSymbol, error: boolean): SurfaceItem[] {
    return type.getProperties().flatMap((property) => {
      // Every error has a name; the class's own item carries which.
      if (error && property.name === 'name') return []
      return this.#member(id, property, this.#cx.classes.get(owner.id) ?? [], false)
    })
  }

  #statics(id: string, symbol: TsSymbol): SurfaceItem[] {
    return this.#checker.getTypeOfSymbol(symbol).getProperties().flatMap((property) => this.#member(id, property, [], true))
  }

  #member(parent: string, symbol: TsSymbol, implementers: readonly TsSymbol[], isStatic: boolean): SurfaceItem[] {
    const decls = this.#cx.declsOf(symbol).filter((decl) => !isInternal(decl))
    const first = decls[0]
    if (first === undefined || symbol.name.startsWith('#') || hasModifier(first, ModifierFlags.Private)) return []
    const named = first.name
    const name = named !== undefined && isComputedPropertyName(named) ? computedName(named) : symbol.name
    const id = `${parent}.${name}`
    this.#check(id, decls)

    const accessor = (symbol.flags & SymbolFlags.Accessor) !== 0
    const readonly = accessor ? (symbol.flags & SymbolFlags.SetAccessor) === 0 : hasModifier(first, ModifierFlags.Readonly)
    const optional = (symbol.flags & SymbolFlags.Optional) !== 0
    const method = (symbol.flags & SymbolFlags.Method) !== 0
    const type = this.#checker.getTypeOfSymbol(symbol)
    const notes = [
      ...(isStatic ? ['static'] : []),
      ...(hasModifier(first, ModifierFlags.Protected) ? ['protected'] : []),
      ...(hasModifier(first, ModifierFlags.Abstract) ? ['abstract'] : []),
      ...(optional ? ['optional'] : []),
      ...(readonly && !method ? ['readonly'] : []),
    ]
    const kind = method ? 'method' : accessor ? 'attribute' : isStatic ? (readonly ? 'constant' : 'attribute') : 'field'
    const literal = isStatic && !method && type.isLiteralType() ? { value: JSON.stringify(type.value) } : {}
    // A member with no body is a stub while a class of the SDK that implements it has one.
    const bodies = first.body === undefined && implementers.length > 0
      ? implementers.flatMap((owner) => {
          const member = this.#checker.getDeclaredTypeOfSymbol(owner).getProperty(symbol.name)
          return member === undefined ? [] : this.#cx.declsOf(member)
        })
      : decls
    const text = method ? this.#callable(id, optional ? type.getNonNullableType() : type, decls) : this.#text(type)
    // `[optional]` says it: the `undefined` the compiler adds to the type would only repeat it.
    const signature = optional ? withoutUndefined(text) : text
    return [{
      id, kind, parent, signature: `${signature}${notes.length === 0 ? '' : ` [${notes.join(', ')}]`}`, ...literal, ...stubOf(bodies),
    }]
  }

  #callable(id: string, type: Type, decls: readonly Decl[]): string {
    this.#check(id, decls)
    const signatures = type.getCallSignatures().map((signature) => this.#checker.signatureToString(signature, undefined, FORMAT))
    return `${signatures.join(' & ')}${defaults(decls)}`
  }

  #text(type: Type, extra = 0): string {
    return this.#checker.typeToString(type, undefined, FORMAT | extra).replace(/\s+/g, ' ')
  }

  #isError(type: Type): boolean {
    return (type.getBaseTypes() ?? []).some((base) => {
      const symbol = base.getSymbol()
      if (symbol === undefined) return false
      return (symbol.name === 'Error' && this.#cx.declsOf(symbol).length === 0) || this.#isError(base)
    })
  }

  // Leaks: a public item must not need a type of the SDK that nobody can name.

  #check(id: string, decls: readonly Decl[]): void {
    const overloaded = decls.some((decl) => decl.parameters !== undefined && decl.body === undefined)
    for (const decl of decls) {
      if (overloaded && decl.body !== undefined) continue // the implementation behind overloads is not public
      for (const parameter of decl.typeParameters ?? []) this.#checkNode(id, parameter)
      for (const parameter of decl.parameters ?? []) {
        if (parameter.type !== undefined) this.#checkNode(id, parameter.type)
        else this.#checkType(id, this.#checker.getTypeAtLocation(parameter), new Set())
      }
      for (const clause of decl.heritageClauses ?? []) {
        // The base itself may be private: its members are listed on the class that is exported.
        for (const type of clause.types) for (const argument of type.typeArguments ?? []) this.#checkNode(id, argument)
      }
      for (const member of decl.members ?? []) if (isUnnamedSignature(member)) this.#checkNode(id, member)
      if (decl.type !== undefined) this.#checkNode(id, decl.type)
      else if (decl.members === undefined && decl.kind !== SyntaxKind.Constructor && decl.kind !== SyntaxKind.SetAccessor) {
        const type = this.#checker.getTypeAtLocation(decl)
        const returned = decl.parameters === undefined || decl.kind === SyntaxKind.GetAccessor
          ? [type]
          : type.getCallSignatures().map((signature) => signature.getReturnType())
        for (const each of returned) this.#checkType(id, each, new Set())
      }
    }
  }

  /** A type as it is written. */
  #checkNode(id: string, node: Node): void {
    const name = isTypeReferenceNode(node) ? node.typeName
      : isExpressionWithTypeArguments(node) ? node.expression
      : isTypeQueryNode(node) ? node.exprName
      : isImportTypeNode(node) ? node.qualifier
      : undefined
    const symbol = name === undefined ? undefined : this.#checker.getSymbolAtLocation(name)
    if (symbol !== undefined) this.#named(id, symbol)
    node.forEachChild((child) => {
      this.#checkNode(id, child)
    })
  }

  /** A type nobody wrote down, so what the compiler inferred. */
  #checkType(id: string, type: Type, seen: Set<number>): void {
    if (seen.has(type.id)) return
    seen.add(type.id)
    const alias = type.getAliasSymbol()
    if (alias !== undefined) {
      this.#named(id, alias)
      for (const argument of type.getAliasTypeArguments()) this.#checkType(id, argument, seen)
      return
    }
    if (type.isUnionType() || type.isIntersectionType()) {
      for (const part of type.getTypes()) this.#checkType(id, part, seen)
      return
    }
    if (!type.isObjectType()) return
    if (type.isTypeReference()) for (const argument of this.#checker.getTypeArguments(type)) this.#checkType(id, argument, seen)
    const symbol = type.getSymbol()
    if (symbol !== undefined && (symbol.flags & (SymbolFlags.Class | SymbolFlags.Interface)) !== 0) {
      this.#named(id, symbol)
      return
    }
    for (const property of type.getProperties()) this.#checkType(id, this.#checker.getTypeOfSymbol(property), seen)
    for (const kind of [SignatureKind.Call, SignatureKind.Construct]) {
      for (const signature of this.#checker.getSignaturesOfType(type, kind)) this.#checkSignature(id, signature, seen)
    }
  }

  #checkSignature(id: string, signature: Signature, seen: Set<number>): void {
    for (const parameter of signature.getParameters()) this.#checkType(id, this.#checker.getTypeOfSymbol(parameter), seen)
    this.#checkType(id, signature.getReturnType(), seen)
  }

  #named(id: string, found: TsSymbol): void {
    const symbol = this.#cx.target(found)
    if ((symbol.flags & SymbolFlags.TypeParameter) !== 0 || this.#cx.exported.has(symbol.id)) return
    const decl = this.#cx.declsOf(symbol)[0]
    if (decl === undefined) return
    this.leaks.add(`${id}: its type needs ${symbol.name}, which no entry point exports${isInternal(decl) ? ' (it is @internal)' : ''}`)
  }
}

/** The path a name is listed under: the root if it is there, else the entry point whose folder
 * holds it, else the first in package.json. */
function canonicalFirst(paths: Exported['paths'], file: string | undefined): [Exported['paths'][number], ...Exported['paths']] {
  const best = paths.find((path) => path.entry.id === ROOT_ID)
    ?? paths.find((path) => file !== undefined && file.startsWith(path.entry.folder))
    ?? paths[0]
  if (best === undefined) throw new Error('an export with no path')
  return [best, ...paths.filter((path) => path !== best)]
}

/** What `stripInternal` leaves out of the `.d.ts`: a declaration whose leading comment says `@internal`. */
function isInternal(decl: Decl): boolean {
  let node: Node = decl
  // The comment of `export const x` stands before the statement, not before the declaration.
  while (node.kind === SyntaxKind.VariableDeclaration || node.kind === SyntaxKind.VariableDeclarationList) node = node.parent
  const text = node.getSourceFile().text
  return text.slice(node.pos, node.getStart(node.getSourceFile(), false)).includes('@internal')
}

/** `(x: A): B`, `new (x: A): B` and `[key: string]: A` in an interface: part of its own signature. */
const isUnnamedSignature = (node: Node) =>
  node.kind === SyntaxKind.CallSignature || node.kind === SyntaxKind.ConstructSignature || node.kind === SyntaxKind.IndexSignature

const hasModifier = (decl: Decl, flag: number) =>
  (decl.modifiers ?? []).some((modifier) => MODIFIERS.get(modifier.kind) === flag)
const MODIFIERS = new Map<number, number>([
  [SyntaxKind.PrivateKeyword, ModifierFlags.Private], [SyntaxKind.ProtectedKeyword, ModifierFlags.Protected],
  [SyntaxKind.AbstractKeyword, ModifierFlags.Abstract], [SyntaxKind.ReadonlyKeyword, ModifierFlags.Readonly],
])

/** `{ stub: true }` when a body, or a value, calls `notImplemented(...)`. */
function stubOf(decls: readonly Decl[]): { stub?: true } {
  const calls = (node: Node): boolean =>
    (isCallExpression(node) && isIdentifier(node.expression) && node.expression.text === 'notImplemented')
    || node.forEachChild((child) => calls(child) || undefined) === true
  return decls.some((decl) => [decl.body, decl.initializer].some((node) => node !== undefined && calls(node))) ? { stub: true } : {}
}

function withoutUndefined(text: string): string {
  const rest = text.endsWith(' | undefined') ? text.slice(0, -' | undefined'.length) : text
  return rest !== text && /^\((?:[^()]|\([^()]*\))*\)$/.test(rest) ? rest.slice(1, -1) : rest
}

const oneLine = (node: Node) => node.getText(node.getSourceFile()).replace(/\s+/g, ' ')
/** `[Symbol.iterator]`, as written: the compiler's own name for it holds a number that changes. */
const computedName = (name: ComputedPropertyName) => `[${oneLine(name.expression)}]`

function typeParameters(decl: Decl | undefined): string {
  const parameters = decl?.typeParameters ?? []
  return parameters.length === 0 ? '' : `<${parameters.map(oneLine).join(', ')}>`
}

/** The bases as written, each kind of clause under its keyword. */
function heritage(decls: readonly (ClassDeclaration | InterfaceDeclaration)[]): string {
  return decls.flatMap((decl) => decl.heritageClauses ?? []).map((clause) => ` ${oneLine(clause)}`).join('')
}

/** ` {size = 4}`: the values parameters have when they are left out, which types do not show. */
function defaults(decls: readonly Decl[]): string {
  const found = decls.flatMap((decl) => {
    const holder = decl.parameters === undefined ? (decl.initializer as Decl | undefined) : decl
    return (holder?.parameters ?? []).flatMap((parameter) =>
      parameter.initializer === undefined ? [] : [`${oneLine(parameter.name)} = ${oneLine(parameter.initializer)}`])
  })
  return found.length === 0 ? '' : ` {${found.join(', ')}}`
}
