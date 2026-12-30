#!/usr/bin/env node
import process from 'node:process'
import type { CliOutput } from './commands.ts'
import { notImplemented } from '../internal/not-implemented.ts'

/** Runs the command with these arguments and gives the exit code. */
export async function main(_argv: readonly string[], _output: CliOutput): Promise<number> {
  return notImplemented('voqalize', 1)
}

main(process.argv.slice(2), {
  stdout: (text) => void process.stdout.write(text),
  stderr: (text) => void process.stderr.write(text),
}).then(
  (code) => {
    process.exitCode = code
  },
  (error: unknown) => {
    process.stderr.write(`voqalize: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  },
)
