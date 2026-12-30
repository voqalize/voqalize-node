import { notImplemented } from '../internal/not-implemented.ts'

async function gen(): Promise<number> {
  return notImplemented('voqalize stage gen')
}

export const COMMANDS = [
  { path: '', help: 'Developer tools. More text.' },
  { path: 'stage', help: 'Stage tools' },
  {
    path: 'stage gen',
    help: 'write a spec out',
    run: gen,
    positionals: [{ name: 'spec', help: 'path to the spec (JSON)' }],
    flags: [{ names: ['--ts'], type: 'string', help: "the page's scene" }],
  },
  {
    path: 'check',
    help: 'lint',
    run: async () => 0,
    positionals: [{ name: 'spec', nargs: '+', help: 'paths' }],
    flags: [
      { names: ['--strict'], type: 'boolean', help: 'fail on a warning too' },
      { names: ['--budget'], type: 'integer', default: 800, help: 'tokens' },
      { names: ['--timeout'], type: 'number', default: 5, help: 'seconds' },
      { names: ['-o', '--out'], type: 'string', help: 'file to write' },
      { names: ['--union-name'], type: 'string', default: 'UiAction', help: 'a name' },
    ],
  },
] as const
