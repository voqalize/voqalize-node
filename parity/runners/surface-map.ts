/**
 * Checks `parity/surface.yaml` against the public interface of Python (`generated/surface/python.json`) and of Node
 * (`parity/surface/node.json`), by the rules in doc/phase0-seams.md.
 *
 *   node parity/runners/surface-map.ts            check, and count the entries of each status
 *   node parity/runners/surface-map.ts --settle   first mark what has landed: a `pending` entry whose
 *     target is there and no stub becomes `differs` when it has a reason, else `same`; a finished
 *     `node_only` name loses its `phase`. Read the diff: `same` says that it behaves as Python does
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { isMap, isScalar, parseDocument, type Node } from 'yaml'
import { REPO_ROOT, generatedPath } from './bench.ts'
import type { Surface, SurfaceItem } from './surface-lister.ts'

export type PythonItem = Omit<SurfaceItem, 'stub'>
export interface PythonSurface { readonly source: string; readonly items: readonly PythonItem[] }

export interface MapCheck {
  readonly problems: readonly string[]
  /** Python's items by status, with those that inherit `left_out`. */
  readonly counts: Readonly<Record<string, number>>
}

interface Entry { readonly status?: unknown; readonly phase?: unknown; readonly node?: unknown; readonly reason?: unknown; readonly kind_ok?: unknown; readonly value_ok?: unknown }

const STATUSES = ['same', 'differs', 'pending', 'left_out']
const TYPES = ['class', 'interface', 'type', 'enum', 'exception']
const FITS: Readonly<Record<string, readonly string[]>> = {
  module: ['module'],
  class: TYPES, struct: TYPES, enum: TYPES, exception: TYPES, type: TYPES, interface: TYPES,
  method: ['method', 'function'], function: ['method', 'function'],
  field: ['field', 'attribute', 'constant'], attribute: ['field', 'attribute', 'constant'],
  constant: ['constant', 'enum_value', 'attribute'], enum_value: ['constant', 'enum_value', 'attribute'],
  cli_command: ['cli_command'], cli_flag: ['cli_flag'],
}

function kindFits(python: PythonItem, node: SurfaceItem): boolean {
  if ((FITS[python.kind] ?? []).includes(node.kind)) return true
  const callable = python.kind === 'method' || python.kind === 'function'
  return callable && ['field', 'attribute', 'constant'].includes(node.kind) && /^(<.*>)?\(.*\) => /.test(node.signature)
}

const isConstant = (item: PythonItem): boolean => item.kind === 'constant' || item.kind === 'enum_value'

/** The model reads this text, so it is Python's to the letter, under `differs` too, and no value_ok excuses it. */
const EXACT_TEXTS = ['voqalize.sdk.voice._RETRY_TEXT']

/** Both lists write a value as JSON, and one as it prints where JSON has no form for it. `45.0` is `45`. */
function sameValue(python: string, node: string): boolean {
  if (python === node) return true
  try {
    return isDeepStrictEqual(JSON.parse(python), JSON.parse(node))
  } catch {
    return false
  }
}

function isJson(text: string): boolean {
  try {
    JSON.parse(text)
    return true
  } catch {
    return false
  }
}

/** What is wrong with the value of a constant that is `same`: both lists must have it, or value_ok says why not. */
function valueProblem(id: string, python: PythonItem, node: SurfaceItem, valueOk: unknown): string | undefined {
  if (!isConstant(python) || python.value === undefined) return valueOk === undefined ? undefined : 'value_ok, and Python has no value'
  const wrong = !isConstant(node) ? `a constant in Python, a ${node.kind} in Node, so nothing holds its value`
    : node.value === undefined ? `${python.value} in Python, and no value in Node's list`
      : sameValue(python.value, node.value) ? undefined : `${python.value} in Python, ${node.value} in Node: not the same`
  const excusable = !EXACT_TEXTS.includes(id) && !(isConstant(node) && node.value !== undefined && isJson(python.value))
  if (valueOk === undefined) return wrong !== undefined && excusable ? `${wrong}; say why in value_ok if it cannot be compared` : wrong
  if (wrong === undefined) return 'value_ok, and the value is the same'
  return excusable ? undefined : `${wrong}, and value_ok cannot excuse that`
}

const isReason = (value: unknown): value is string =>
  typeof value === 'string' && [...value.replaceAll(/[\s\p{C}\p{Z}]/gu, '')].length >= 8
const isPhase = (value: unknown): value is number => typeof value === 'number' && [1, 2, 3, 4].includes(value)

function parentChain(items: ReadonlyMap<string, { readonly parent: string | null }>, id: string): string[] {
  const chain: string[] = []
  for (let parent = items.get(id)?.parent; parent != null && !chain.includes(parent); parent = items.get(parent)?.parent) chain.push(parent)
  return chain
}

/** The entries of one section, or the problems that leave nothing to check. */
function section(root: Readonly<Record<string, unknown>>, name: string, problems: string[]): Map<string, Entry> {
  const value = root[name]
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    problems.push(`${name}: not a mapping`)
    return new Map()
  }
  return new Map(Object.entries(value).flatMap(([id, entry]): [string, Entry][] => {
    if (typeof entry === 'object' && entry !== null && !Array.isArray(entry)) return [[id, entry]]
    problems.push(`${id}: not a mapping`)
    return []
  }))
}

export function checkMap(text: string, python: PythonSurface, node: Surface): MapCheck {
  const problems: string[] = []
  const counts: Record<string, number> = { same: 0, differs: 0, pending: 0, left_out: 0 }
  const document = parseDocument(text)
  if (document.errors.length > 0) return { problems: document.errors.map((error) => error.message), counts }
  const root: unknown = document.toJS()
  if (typeof root !== 'object' || root === null) return { problems: ['the map is empty'], counts }
  const map = root as Readonly<Record<string, unknown>>
  for (const key of Object.keys(map)) if (!['python', 'items', 'node_only'].includes(key)) problems.push(`${key}: an unknown section`)
  if (map['python'] !== python.source) problems.push(`python: the map is for ${String(map['python'])}, the bench has ${python.source}`)

  const entries = section(map, 'items', problems)
  const nodeOnly = section(map, 'node_only', problems)
  const pythonItems = new Map(python.items.map((item) => [item.id, item]))
  const nodeItems = new Map(node.items.map((item) => [item.id, item]))
  const targets = new Map<string, string[]>()
  const aliases = new Map(node.items.flatMap((item) => (item.aliases ?? []).map((alias) => [alias, item.id] as const)))
  const missing = (target: string) => {
    const canonical = aliases.get(target)
    return canonical === undefined ? `${target} is not in Node` : `${target} is only another name of ${canonical}`
  }
  const isUnfinished = (id: string) =>
    nodeItems.get(id)?.stub === true || node.items.some((item) => item.stub === true && parentChain(nodeItems, item.id).includes(id))

  for (const item of python.items) {
    const { id } = item
    const add = (problem: string) => problems.push(`${id}: ${problem}`)
    const entry = entries.get(id)
    const above = parentChain(pythonItems, id).find((parent) => entries.get(parent)?.status === 'left_out')
    if (entry === undefined) {
      if (above === undefined) add('not in the map')
      else counts['left_out']! += 1
      continue
    }
    const { status, phase, node: target, reason, kind_ok: kindOk, value_ok: valueOk } = entry
    for (const key of Object.keys(entry)) if (!['status', 'phase', 'node', 'reason', 'kind_ok', 'value_ok'].includes(key)) add(`an unknown field, ${key}`)
    if (typeof status !== 'string' || !STATUSES.includes(status)) {
      add(`status must be one of ${STATUSES.join(', ')}`)
      continue
    }
    counts[status]! += 1
    if (above !== undefined && status !== 'left_out') add(`${above} is left out, and so is everything under it`)
    if (reason !== undefined ? !isReason(reason) : status === 'differs' || status === 'left_out') add('needs a real reason')
    if (kindOk !== undefined && !isReason(kindOk)) add('kind_ok needs a real reason')
    if (valueOk !== undefined && !isReason(valueOk)) add('value_ok needs a real reason')
    if (valueOk !== undefined && status !== 'same' && status !== 'pending') add(`value_ok is only for same and pending, not ${status}`)
    if (status === 'same' && reason !== undefined) add('`same` has no reason: is it `differs`?')
    if (status === 'pending' ? !isPhase(phase) : phase !== undefined) add(status === 'pending' ? 'pending needs a phase from 1 to 4' : `phase is only for pending, not ${status}`)

    if (status === 'left_out') {
      if (target !== undefined || kindOk !== undefined) add('left out, so it has no node and no kind_ok')
      continue
    }
    if (target === undefined) {
      add(`${status} needs the name in Node`)
      if (kindOk !== undefined) add('kind_ok without a name in Node')
      continue
    }
    if (typeof target !== 'string' || target === '') {
      add('node must be a name')
      continue
    }
    if (status === 'same' || (status === 'pending' && reason === undefined)) targets.set(target, [...(targets.get(target) ?? []), id])
    const found = nodeItems.get(target)
    if (found === undefined) {
      if (status !== 'pending' || aliases.has(target)) add(missing(target))
      continue
    }
    if (status === 'pending' && found.stub !== true) add(`${target} is there and is no stub: not pending any more`)
    if (status !== 'pending' && found.stub === true) add(`${target} is a stub: pending, not ${status}`)
    const fits = kindFits(item, found)
    if (!fits && kindOk === undefined) add(`a ${item.kind} in Python, a ${found.kind} in Node: say why in kind_ok`)
    if (fits && kindOk !== undefined) add('kind_ok, and the kinds do fit')
    if (found.stub !== true && (status === 'same' || (status === 'differs' && EXACT_TEXTS.includes(id)))) {
      const problem = valueProblem(id, item, found, valueOk)
      if (problem !== undefined) add(problem)
    }
  }
  for (const id of entries.keys()) if (!pythonItems.has(id)) problems.push(`${id}: not in Python's public interface`)
  for (const [target, ids] of targets) if (ids.length > 1) problems.push(`${target}: ${ids.join(' and ')} cannot all be the same`)

  const mapped = new Set([...entries.values()].map((entry) => entry.node))
  for (const [id, entry] of nodeOnly) {
    const add = (problem: string) => problems.push(`${id}: ${problem}`)
    for (const key of Object.keys(entry)) if (!['phase', 'reason'].includes(key)) add(`an unknown field, ${key}`)
    if (!isReason(entry.reason)) add('node_only needs a real reason')
    if (mapped.has(id)) add('node_only, and Python has it')
    if (entry.phase !== undefined && !isPhase(entry.phase)) add('a phase is a number from 1 to 4')
    const found = nodeItems.get(id)
    if (found === undefined) {
      if (entry.phase === undefined || aliases.has(id)) add(missing(id))
      continue
    }
    if (found.kind === 'module') add('a whole module cannot be node_only')
    if (entry.phase === undefined && isUnfinished(id)) add('a stub, or has one under it: it needs a phase')
    if (entry.phase !== undefined && !isUnfinished(id)) add('it is there and holds no stub: remove its phase')
  }
  for (const { id } of node.items) {
    if (mapped.has(id) || nodeOnly.has(id) || parentChain(nodeItems, id).some((parent) => nodeOnly.has(parent))) continue
    problems.push(`${id}: in Node, and not in the map`)
  }
  return { problems, counts }
}

/** The map with what has landed marked, comments and layout kept. */
export function settleMap(text: string, node: Surface): { readonly text: string; readonly settled: readonly string[] } {
  const nodeItems = new Map(node.items.map((item) => [item.id, item]))
  const unfinished = new Set(node.items.filter((item) => item.stub === true).flatMap((item) => [item.id, ...parentChain(nodeItems, item.id)]))
  const document = parseDocument(text)
  if (document.errors.length > 0) throw document.errors[0]!
  const edits: { readonly at: number; readonly end: number; readonly text: string }[] = []
  const settled: string[] = []
  const each = (name: string, edit: (id: string, entry: Entry, source: string) => string) => {
    const entries = document.get(name)
    if (!isMap(entries)) return
    for (const { key, value } of entries.items) {
      if (!isScalar(key) || !isMap(value)) continue
      const [at, end] = (value as Node).range!
      const before = text.slice(at, end)
      const after = edit(String(key.value), value.toJSON() as Entry, before)
      if (after === before) continue
      edits.push({ at, end, text: after })
      settled.push(String(key.value))
    }
  }
  each('items', (_, entry, source) => {
    const found = typeof entry.node === 'string' ? nodeItems.get(entry.node) : undefined
    if (entry.status !== 'pending' || found === undefined || found.stub === true) return source
    return source.replace(/status: pending, phase: \d/, `status: ${entry.reason === undefined ? 'same' : 'differs'}`)
  })
  each('node_only', (id, entry, source) =>
    entry.phase === undefined || !nodeItems.has(id) || unfinished.has(id) ? source : source.replace(/phase: \d, /, ''))
  let result = text
  for (const edit of edits.sort((a, b) => b.at - a.at)) result = result.slice(0, edit.at) + edit.text + result.slice(edit.end)
  return { text: result, settled }
}

export const MAP_PATH = join(REPO_ROOT, 'parity', 'surface.yaml')
export const NODE_PATH = join(REPO_ROOT, 'parity', 'surface', 'node.json')

if (import.meta.main) {
  const { values } = parseArgs({ options: { settle: { type: 'boolean', default: false } } })
  const node = JSON.parse(readFileSync(NODE_PATH, 'utf8')) as Surface
  const python = JSON.parse(readFileSync(generatedPath('surface', 'python.json'), 'utf8')) as PythonSurface
  let text = readFileSync(MAP_PATH, 'utf8')
  if (values.settle) {
    const result = settleMap(text, node)
    text = result.text
    writeFileSync(MAP_PATH, text)
    for (const id of result.settled) console.log(`settled: ${id}`)
  }
  const { problems, counts } = checkMap(text, python, node)
  for (const problem of problems) console.error(problem)
  console.log(`${python.items.length} Python items: ${Object.entries(counts).map(([status, count]) => `${count} ${status}`).join(', ')}`)
  if (problems.length > 0) process.exitCode = 1
}
