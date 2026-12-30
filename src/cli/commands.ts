/**
 * What the `voqalize` command takes, in one table. `main.ts` reads the command line by it, so an
 * option that is not here does not exist. Importing this file does nothing.
 */
import { notImplemented } from '../internal/not-implemented.ts'
import { runTypes } from './types.ts'

/** One option of a command. */
export interface CliFlag {
  /** Every spelling, dashes included. */
  readonly names: readonly string[]
  readonly type: 'boolean' | 'string' | 'integer' | 'number'
  /** Its value when it is not given. Left out: false for a boolean, unset for the others. */
  readonly default?: boolean | string | number | undefined
  readonly help: string
  /** The phase that brings it, while the option is refused. */
  readonly pending?: 2 | 3 | undefined
}

/** One argument of a command that has no dashes. */
export interface CliPositional {
  readonly name: string
  /** How many: none or one, any number, or at least one. Left out: exactly one. */
  readonly nargs?: '?' | '*' | '+' | undefined
  readonly help: string
}

/** What the caller typed, by the long name of the option without its dashes. */
export interface CliArguments {
  readonly flags: Readonly<Record<string, boolean | string | number | undefined>>
  /** The arguments without dashes, by name. */
  readonly positionals: Readonly<Record<string, readonly string[]>>
}

/** Ends a command with a message for the person who typed it. `usage` says that the command line was wrong. */
export class CliError extends Error {
  readonly usage: boolean
  constructor(message: string, usage = false) {
    super(message)
    this.usage = usage
  }
}

/** Where a command writes. */
export interface CliOutput {
  readonly stdout: (text: string) => void
  readonly stderr: (text: string) => void
}

/** One command. */
export interface CliCommand {
  /** The words after `voqalize`. */
  readonly path: string
  readonly help: string
  /** Runs it and gives the exit code. Left out for a command that only holds others. */
  readonly run?: ((args: CliArguments, output: CliOutput) => Promise<number>) | undefined
  readonly flags?: readonly CliFlag[] | undefined
  readonly positionals?: readonly CliPositional[] | undefined
}

const OUT: CliFlag = {
  names: ['-o', '--out'],
  type: 'string',
  help: 'file to write; standard output when left out',
}

export const COMMANDS: readonly CliCommand[] = [
  { path: '', help: 'Tools for writing a Voqalize brain.' },
  {
    path: 'types',
    help: "write TypeScript types for your app from a brain's actions and events",
    positionals: [
      {
        name: 'module',
        nargs: '?',
        help: 'path of the module that exports your defineAction and defineEvent values',
      },
    ],
    flags: [
      {
        names: ['--scene'],
        type: 'string',
        help: 'a Stage Spec (JSON): write its moves as a TypeScript module instead, like stage gen --brain',
        pending: 2,
      },
      OUT,
      {
        names: ['--union-name'],
        type: 'string',
        default: 'UiAction',
        help: 'name of the union of all actions',
      },
      {
        names: ['--event-union-name'],
        type: 'string',
        default: 'AppEvent',
        help: 'name of the union of all app events',
      },
    ],
    run: runTypes,
  },
  { path: 'stage', help: 'work with a Stage Spec: generate, check, schema' },
  {
    path: 'stage gen',
    help: 'write a spec out as modules for the brain and the page, and as lines for the prompt',
    positionals: [{ name: 'spec', help: 'path of the Stage Spec (JSON)' }],
    flags: [
      { names: ['--brain'], type: 'string', help: "file for the brain's TypeScript module" },
      { names: ['--ts'], type: 'string', help: "file for the page's TypeScript module" },
      {
        names: ['--json'],
        type: 'string',
        help: 'file for the spec as the page reads it, for a page without a build step',
      },
      {
        names: ['--prompt'],
        type: 'string',
        help: 'file for the lines that teach the model each cue',
      },
    ],
    run: async () => notImplemented('voqalize stage gen', 2),
  },
  {
    path: 'stage check',
    help: 'check one or more specs',
    positionals: [{ name: 'spec', nargs: '+', help: 'path of a Stage Spec (JSON)' }],
    flags: [
      { names: ['--strict'], type: 'boolean', help: 'fail on a warning too' },
      {
        names: ['--budget'],
        type: 'integer',
        default: 800,
        help: 'how many tokens the cue lines may take (800 by default)',
      },
    ],
    run: async () => notImplemented('voqalize stage check', 2),
  },
  {
    path: 'stage schema',
    help: 'print the JSON Schema of a Stage Spec',
    flags: [OUT],
    run: async () => notImplemented('voqalize stage schema', 2),
  },
  {
    path: 'conformance',
    help: 'test whether a brain behaves as Voqalize expects',
    flags: [
      { names: ['--brain-url'], type: 'string', help: 'the brain to test: ws://host:port' },
      {
        names: ['--private-key'],
        type: 'string',
        help: 'PEM file of the key to sign the connection token with',
      },
      {
        names: ['--no-auth'],
        type: 'boolean',
        help: 'send no token, for a brain with allowUnverified',
      },
      {
        names: ['--no-reference'],
        type: 'boolean',
        help: "leave out the scenarios that need the reference brain's words",
      },
      {
        names: ['--reference'],
        type: 'boolean',
        help: 'run those scenarios even if the brain does not seem to know the words',
      },
      { names: ['--only'], type: 'string', help: 'names of the scenarios to run, with commas' },
      {
        names: ['--timeout'],
        type: 'number',
        default: 5,
        help: 'how many seconds to wait for the brain each time',
      },
      {
        names: ['--self-test'],
        type: 'boolean',
        help: 'run every scenario against the reference brain that comes with the kit',
      },
      { names: ['--fail-on-skip'], type: 'boolean', help: 'fail when a scenario was left out' },
    ],
    run: async () => notImplemented('voqalize conformance', 3),
  },
]
