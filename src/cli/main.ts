#!/usr/bin/env node
import process from 'node:process'
import { parseArgs, type ParseArgsOptionsConfig } from 'node:util'
import {
  CliError,
  COMMANDS,
  type CliArguments,
  type CliCommand,
  type CliFlag,
  type CliOutput,
  type CliPositional,
} from './commands.ts'
import { notImplemented } from '../internal/not-implemented.ts'
import { pyFloat, pyInt } from '../internal/py-number.ts'
import { errorMessage, isA } from '../internal/safe-text.ts'

/** Runs the command with these arguments and gives the exit code: 2 for a command line it cannot read, as in Python. */
export async function main(argv: readonly string[], output: CliOutput): Promise<number> {
  let command = find('')
  let words = 0
  for (; words < argv.length; words++) {
    const word = argv[words]!
    // An empty argument is no command, and not the one before it either.
    const next = COMMANDS.find(({ path }) => word !== '' && path === `${command.path} ${word}`.trim())
    if (next === undefined) break
    command = next
  }
  const rest = argv.slice(words)
  const name = `voqalize ${command.path}`.trim()
  try {
    const args = read(command, rest)
    if (args === null) {
      output.stdout(helpOf(command))
      return 0
    }
    if (command.run === undefined) {
      const known = below(command).map(({ path }) => path.split(' ').at(-1)).join(', ')
      const [word] = args.positionals['command'] ?? []
      throw new CliError(word === undefined ? `say which command: ${known}` : `there is no command '${word}', only: ${known}`, true)
    }
    return await command.run(args, output)
  } catch (error) {
    const usage = isA(error, CliError) && error.usage
    if (usage) output.stderr(`${usageOf(command)}\n`)
    output.stderr(`${name}: ${errorMessage(error)}\n`)
    return usage ? 2 : 1
  }
}

const find = (path: string): CliCommand => COMMANDS.find((command) => command.path === path)!

/** The commands one word longer than this one. */
const below = (command: CliCommand): CliCommand[] =>
  COMMANDS.filter(({ path }) => path !== '' && path.split(' ').slice(0, -1).join(' ') === command.path)

const longName = (flag: CliFlag): string =>
  flag.names.reduce((longest, name) => (name.length > longest.length ? name : longest)).replace(/^-+/, '')

/** What was typed, by the command's table. Null when it asks for help. */
function read(command: CliCommand, argv: readonly string[]): CliArguments | null {
  const flags = command.flags ?? []
  const options: ParseArgsOptionsConfig = { help: { type: 'boolean', short: 'h' } }
  for (const flag of flags) {
    const short = flag.names.find((name) => /^-[^-]$/.test(name))?.slice(1)
    options[longName(flag)] = { type: flag.type === 'boolean' ? 'boolean' : 'string', ...(short === undefined ? {} : { short }) }
  }
  let parsed
  try {
    parsed = parseArgs({ args: withNegatives(argv, flags), options, allowPositionals: true, strict: true })
  } catch (error) {
    throw new CliError(errorMessage(error), true)
  }
  if (parsed.values['help'] === true) return null

  const values = flags.map((flag): [string, boolean | string | number | undefined] => {
    const value = parsed.values[longName(flag)] as string | boolean | undefined
    if (value === undefined) return [longName(flag), flag.default ?? (flag.type === 'boolean' ? false : undefined)]
    if (flag.pending !== undefined) notImplemented(`voqalize ${command.path} --${longName(flag)}`, flag.pending)
    if (flag.type !== 'integer' && flag.type !== 'number') return [longName(flag), value]
    const number = flag.type === 'integer' ? pyInt(String(value)) : pyFloat(String(value))
    if (number === null || !(flag.type === 'integer' ? Number.isSafeInteger(number) : Number.isFinite(number))) {
      throw new CliError(`--${longName(flag)} takes a ${flag.type === 'integer' ? 'whole ' : ''}number, not '${String(value)}'`, true)
    }
    return [longName(flag), number]
  })
  const positionals = command.run === undefined
    ? { command: parsed.positionals }
    : shareOut(command.positionals ?? [], parsed.positionals)
  return { flags: Object.fromEntries(values), positionals }
}

/** `--timeout -1` as `--timeout=-1`: Python takes a negative number for a value, and Node for another option. */
function withNegatives(argv: readonly string[], flags: readonly CliFlag[]): string[] {
  const numeric = new Set(flags.filter(({ type }) => type === 'integer' || type === 'number').flatMap(({ names }) => names))
  const out: string[] = []
  for (const word of argv) {
    const before = out.at(-1)
    if (before !== undefined && numeric.has(before) && /^-(?:\d+|\d*\.\d+)$/.test(word)) out[out.length - 1] = `${before}=${word}`
    else out.push(word)
  }
  return out
}

/** Gives each positional its words. Only the last one of a command takes more than one. */
function shareOut(positionals: readonly CliPositional[], words: readonly string[]): Record<string, readonly string[]> {
  const left = [...words]
  const out = positionals.map(({ name, nargs }): [string, readonly string[]] => {
    const taken = left.splice(0, nargs === '*' || nargs === '+' ? left.length : 1)
    if (taken.length === 0 && (nargs === undefined || nargs === '+')) throw new CliError(`<${name}> is missing`, true)
    return [name, taken]
  })
  if (left.length > 0) throw new CliError(`it does not take '${left.join(' ')}'`, true)
  return Object.fromEntries(out)
}

const flagText = (flag: CliFlag): string =>
  flag.names.join(', ') + (flag.type === 'boolean' ? '' : ` <${flag.type === 'string' ? longName(flag) : flag.type}>`)

function usageOf(command: CliCommand): string {
  const words = (command.positionals ?? []).map(({ name, nargs }) =>
    nargs === undefined ? `<${name}>` : nargs === '+' ? `<${name}> ...` : nargs === '*' ? `[${name} ...]` : `[${name}]`)
  if (command.run === undefined) words.push('<command>')
  return ['usage: voqalize', command.path, '[options]', ...words].filter((word) => word !== '').join(' ')
}

function helpOf(command: CliCommand): string {
  const rows = (title: string, entries: readonly (readonly [string, string])[]): string[] => {
    const width = Math.max(...entries.map(([name]) => name.length))
    return entries.length === 0 ? [] : ['', `${title}:`, ...entries.map(([name, help]) => `  ${name.padEnd(width)}  ${help}`)]
  }
  return [
    usageOf(command),
    '',
    command.help,
    ...rows('arguments', (command.positionals ?? []).map(({ name, help }) => [name, help])),
    ...rows('commands', below(command).map(({ path, help }) => [path.split(' ').at(-1)!, help])),
    ...rows('options', [...(command.flags ?? []).map((flag) => [flagText(flag), flag.help] as const), ['-h, --help', 'show this help']]),
    '',
  ].join('\n')
}

if (import.meta.main) {
  void main(process.argv.slice(2), {
    stdout: (text) => void process.stdout.write(text),
    stderr: (text) => void process.stderr.write(text),
  }).then((code) => {
    // A brain's module may have started something, such as a server, that would keep the command
    // running. What was written goes out first.
    process.stdout.write('', () => process.stderr.write('', () => process.exit(code)))
  })
}
