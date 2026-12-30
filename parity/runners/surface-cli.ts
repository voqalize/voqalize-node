/**
 * The `voqalize` command's half of the interface lister.
 *
 * `src/cli/commands.ts` exports `COMMANDS`, one plain table that both the command and this file read:
 * the command parses its arguments from it, so a flag that is not in the table does not work and
 * cannot be missing from the list. The module must do nothing when it is imported.
 */
import type { SurfaceItem } from './surface-lister.ts'

export interface CliFlag {
  /** Every spelling, dashes included: `['-o', '--out']`. It is listed under the longest. */
  readonly names: readonly string[]
  readonly type: 'boolean' | 'string' | 'integer' | 'number'
  /** Left out: `false` for a boolean, unset for the others. */
  readonly default?: boolean | string | number | undefined
  readonly help: string
  /** The phase that brings it, while the option is refused. It is listed as a stub. */
  readonly pending?: 2 | 3 | undefined
}

export interface CliPositional {
  readonly name: string
  /** Left out: exactly one. */
  readonly nargs?: '?' | '*' | '+' | undefined
  readonly help: string
}

export interface CliCommand {
  /** The words after `voqalize`: `'stage gen'`, and `''` for the command itself. */
  readonly path: string
  readonly help: string
  /** What runs it. Absent on a command that only groups others. While its body calls
   * `notImplemented(...)`, the command and its flags are listed as stubs. */
  readonly run?: ((...args: never[]) => unknown) | undefined
  readonly flags?: readonly CliFlag[] | undefined
  readonly positionals?: readonly CliPositional[] | undefined
}

const FLAG_NAME = /^-(?:[A-Za-z]|-[a-z][a-z0-9-]*)$/

/** The items of a command table. Signatures are the ones the judge normalises for a flag:
 * `names=-o,--out type=string default=""`, or `nargs=+` for a positional that is not exactly one. */
export function listCli(bin: string, commands: readonly CliCommand[]): SurfaceItem[] {
  const byPath = new Map(commands.map((command) => [command.path, command]))
  const fail = (path: string, problem: string): never => {
    throw new Error(`src/cli/commands.ts: "${`${bin} ${path}`.trim()}" ${problem}`)
  }
  if (byPath.size !== commands.length) fail('', 'or another command is in the table twice')
  if (!byPath.has('')) fail('', 'has no entry of its own (path: \'\')')

  const items: SurfaceItem[] = []
  for (const command of commands) {
    const { path } = command
    if (path !== path.split(/\s+/).join(' ')) fail(path, 'has stray spaces in its path')
    const parent = path === '' ? null : path.split(' ').slice(0, -1).join(' ')
    if (parent !== null && !byPath.has(parent)) fail(path, `has no entry for its parent "${parent}"`)
    const id = cliId(bin, path)
    const stub = isStub(command, commands)
    const add = (name: string, signature: string, help: string, pending = false) => {
      if (items.some((item) => item.id === `${id} ${name}`)) fail(path, `declares ${name} twice`)
      if (help.trim() === '') fail(path, `gives ${name} no help text`)
      items.push(item(`${id} ${name}`, 'cli_flag', id, signature, help, stub || pending))
    }
    if (command.help.trim() === '') fail(path, 'has no help text')
    items.push(item(id, 'cli_command', parent === null ? null : cliId(bin, parent), '', command.help, stub))
    for (const positional of command.positionals ?? []) {
      add(`<${positional.name}>`, positional.nargs === undefined ? '' : `nargs=${positional.nargs}`, positional.help)
    }
    for (const flag of command.flags ?? []) {
      const bad = flag.names.find((name) => !FLAG_NAME.test(name))
      if (flag.names.length === 0 || bad !== undefined) fail(path, `has a flag with a bad name: ${bad ?? 'none'}`)
      const name = flag.names.reduce((a, b) => (b.length > a.length ? b : a))
      add(name, `names=${flag.names.join(',')} ${typeAndDefault(flag, (problem) => fail(path, `${name} ${problem}`))}`, flag.help, flag.pending !== undefined)
    }
  }
  return items
}

const cliId = (bin: string, path: string) => `cli:${`${bin} ${path}`.trim()}`

function item(
  id: string, kind: 'cli_command' | 'cli_flag', parent: string | null, signature: string, help: string, stub: boolean,
): SurfaceItem {
  return { id, kind, parent, signature, value: firstSentence(help), ...(stub ? { stub: true as const } : {}) }
}

/** A command that only groups others is a stub while all of them are. */
function isStub(command: CliCommand, all: readonly CliCommand[]): boolean {
  if (command.run !== undefined) return /\bnotImplemented\)?\s*\(/.test(command.run.toString())
  const prefix = command.path === '' ? '' : `${command.path} `
  const below = all.filter((other) => other.run !== undefined && other.path.startsWith(prefix))
  return below.length > 0 && below.every((other) => isStub(other, all))
}

function typeAndDefault(flag: CliFlag, fail: (problem: string) => never): string {
  const { type, default: value } = flag
  const wrong = () => fail(`has a default that is not a ${type}: ${JSON.stringify(value)}`)
  switch (type) {
    case 'boolean':
      if (value !== undefined && typeof value !== 'boolean') return wrong()
      return `type=bool default=${value ?? false}`
    case 'string':
      if (value !== undefined && typeof value !== 'string') return wrong()
      return `type=string default=${JSON.stringify(value ?? '')}`
    case 'integer':
      if (value === undefined) return 'type=int'
      if (!Number.isSafeInteger(value)) return wrong()
      return `type=int default=${String(value)}`
    case 'number':
      if (value === undefined) return 'type=float64'
      if (typeof value !== 'number' || !Number.isFinite(value)) return wrong()
      return `type=float64 default=${Number.isInteger(value) ? value.toFixed(1) : String(value)}`
  }
}

export const firstSentence = (text: string) => (/^.*?[.!?](?=\s|$)/s.exec(text.trim())?.[0] ?? text.trim()).replace(/\s+/g, ' ')
