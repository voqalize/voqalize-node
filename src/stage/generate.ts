import type { ArgSpec, MoveSpec, StageSpec } from './spec.ts'
import { parseSpecText, toDocument, writePy, type Py, type PyDict } from './spec-json.ts'
import { checkSpecDocument, dumpSpec } from './spec-rules.ts'

/** The spec as the page reads it: with its kits, and without what only the brain needs. */
export function pageSpec(spec: StageSpec): Record<string, unknown> {
  return toDocument(pageDocument(spec)) as Record<string, unknown>
}

/** `pageSpec` as JSON text, for a page without a build step. */
export function renderJson(spec: StageSpec): string {
  return `${writePy(pageDocument(spec), 'indented')}\n`
}

/** The lines that teach the model each cue, for your prompt. */
export function renderPrompt(spec: StageSpec): string {
  return spec.promptLines().map((line) => `${line}\n`).join('')
}

/**
 * The page's TypeScript module: the types of the moves, and the spec. `source` and `command` go in
 * its first lines, which say where it comes from.
 */
export function renderTypescript(
  spec: StageSpec,
  { source, command }: { readonly source: string; readonly command: string },
): string {
  return [
    ...head(source, command),
    'import { defineScene } from "@voqalize/stage";',
    '',
    `/** The moves of ${spec.id}, from its Stage Spec. */`,
    `export const scene = defineScene(${writePy(pageDocument(spec), 'indented')});`,
    '',
    `export const SPEC_SHA256 = "${spec.sha256}";`,
    '',
  ].join('\n')
}

const head = (source: string, command: string): string[] => [
  `// Generated from ${source} by \`voqalize stage gen\`. Do not edit — regenerate with:`,
  `//   ${command}`,
]

const get = (holder: PyDict, key: string): PyDict[] => (holder.get(key) ?? []) as PyDict[]
const drop = (holder: PyDict, ...keys: string[]): void => keys.forEach((key) => holder.delete(key))

function pageDocument(spec: StageSpec): PyDict {
  // From the canonical text, which has every number as it was written.
  const data = dumpSpec(checkSpecDocument(parseSpecText(spec.canonical())))
  // The kits are in the moves, slices and events already.
  drop(data, 'languages', 'kits')
  for (const move of get(data, 'moves')) {
    drop(move, 'say', 'claims', 'objects', 'doc', 'notes')
    for (const arg of get(move, 'args')) drop(arg, 'doc')
  }
  for (const slice of get(data, 'slices')) {
    drop(slice, 'doc', 'window')
    dropDocs(get(slice, 'fields'))
  }
  for (const event of get(data, 'events')) drop(event, 'note', 'doc', 'react', 'ask')
  for (const plugin of get(data, 'plugins')) {
    drop(plugin, 'doc')
    for (const arg of get(plugin, 'args')) drop(arg, 'doc')
    dropDocs(get(plugin, 'output'))
  }
  return data
}

function dropDocs(fields: readonly PyDict[]): void {
  for (const field of fields) {
    drop(field, 'doc')
    dropDocs(get(field, 'fields'))
  }
}

/** The brain's TypeScript module: the moves, the types of their arguments, and `SPEC`. */
export function renderBrain(
  spec: StageSpec,
  { source, command }: { readonly source: string; readonly command: string },
): string {
  const { moves, slices } = spec
  const out = [
    ...head(source, command),
    `import { loadSpec, type MoveSet, type ${moves.length > 0 ? 'Stage, type ' : ''}StageSpec } from "@voqalize/agent-sdk/stage";`,
    '',
    `/** The Stage Spec of ${spec.id}, carried here so that the brain reads no file when it runs. */`,
    `export const SPEC: StageSpec = loadSpec(${literal(spec.canonical())});`,
    '',
    "/** The spec's hash: a page that reads another spec reports a different one. */",
    `export const SPEC_SHA256 = "${spec.sha256}";`,
    '',
    '/** The moves, for a `Stage`. */',
    'export const MOVES: MoveSet = SPEC.moveSet();',
    '',
    '/** The line that teaches each cue, for your prompt. */',
    ...listOf('export const PROMPT_LINES: readonly string[] =', spec.promptLines(), ''),
  ]
  if (moves.length > 0) {
    out.push(
      '',
      '/** The arguments of each move, by its id. */',
      'export interface MoveArgs {',
      ...moves.flatMap(argsOf),
      '}',
      '',
      '/** `stage.send`, where the compiler checks the arguments of each move. */',
      'export function send<Id extends keyof MoveArgs>(',
      '  stage: Stage,',
      '  move: Id,',
      '  args: MoveArgs[Id],',
      '  options?: { readonly when?: "now" | "quiet"; readonly queue?: boolean },',
      '): string | null {',
      '  // Checked above, and more exactly than `stage.send` does.',
      '  return stage.send(move, args as never, options);',
      '}',
    )
  }
  if (slices.length > 0) {
    const what = slices.map(({ id, doc }) => (doc === '' ? id : `${id}: ${doc}`)).join('; ')
    out.push(
      '',
      "/** The slices of the page's state that a tool may read. */",
      ...listOf('export const SLICE_IDS =', slices.map(({ id }) => id), ' as const'),
      'export type SliceId = (typeof SLICE_IDS)[number];',
      '',
      "/** What to tell the model about the read tool's argument. */",
      `export const SLICE_HELP = ${literal(`Which part of their screen to read. ${what}.`)};`,
    )
  }
  return [...out, ''].join('\n')
}

const literal = (value: Py): string => writePy(value, 'canonical')

function listOf(start: string, items: readonly string[], end: string): string[] {
  if (items.length === 0) return [`${start} []${end};`]
  return [`${start} [`, ...items.map((item) => `  ${literal(item)},`), `]${end};`]
}

function argsOf({ id, args, doc, notes }: MoveSpec): string[] {
  const about = comment([doc, ...notes], '  ')
  if (args.length === 0) return [...about, `  readonly ${literal(id)}: Readonly<Record<string, never>>;`]
  return [...about, `  readonly ${literal(id)}: {`, ...args.flatMap(argOf), '  };']
}

function argOf(arg: ArgSpec): string[] {
  const preset = arg.default === null ? '' : `When left out: ${typeof arg.default === 'string' ? literal(arg.default) : arg.default}.`
  const type = arg.optional ? `${typeOf(arg)} | null` : typeOf(arg)
  return [
    ...comment([arg.doc, preset], '    '),
    `    readonly ${arg.name}${arg.required ? '' : '?'}: ${type};`,
  ]
}

function typeOf({ type, enum: values, items }: ArgSpec): string {
  if (type !== 'array') return plainType(type, values)
  const item = plainType(items?.type ?? 'string', items?.enum ?? null)
  return `readonly ${item.includes('|') ? `(${item})` : item}[]`
}

function plainType(type: string, values: readonly string[] | null): string {
  // As in Python, a list that allows nothing is not written as a type. `stage check` reports it.
  if (values !== null && values.length > 0) return values.map(literal).join(' | ')
  return type === 'integer' || type === 'number' ? 'number' : type
}

/** The paragraphs as a doc comment; nothing when all are empty. */
function comment(paragraphs: readonly string[], indent: string): string[] {
  const lines = paragraphs
    .flatMap((text) => text.trim().split(/\r\n|[\n\r\u2028\u2029]/))
    .map((line) => line.trimEnd().replaceAll('*/', '*\\/'))
    .filter((line) => line !== '')
  if (lines.length === 0) return []
  if (lines.length === 1) return [`${indent}/** ${lines[0]} */`]
  return [`${indent}/**`, ...lines.map((line) => `${indent} * ${line}`), `${indent} */`]
}
