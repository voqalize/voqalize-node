/** `voqalize conformance`: runs the conformance kit against a brain that is up, and prints its report. */
import { readFileSync } from 'node:fs'
import { ConformanceBrain } from '../conformance/reference.ts'
import { generateKeypair } from '../conformance/connection.ts'
import { brainServer } from '../conformance/host.ts'
import { checkNames, runSuite, type Report } from '../conformance/report.ts'
import { errorMessage } from '../internal/safe-text.ts'
import { CliError, type CliArguments, type CliOutput } from './commands.ts'

export async function runConformance({ flags }: CliArguments, output: CliOutput): Promise<number> {
  const defaultTimeoutMs = (flags['timeout'] as number) * 1000
  try {
    checkNames(namesIn(flags))
  } catch (error) {
    throw new CliError(`--only: ${errorMessage(error)}`, true)
  }
  const report = flags['self-test'] === true ? await selfTest(defaultTimeoutMs) : await test(flags, defaultTimeoutMs)
  output.stdout(`${report.summary()}\n`)
  if (!report.ok) return 1
  if (flags['fail-on-skip'] === true && report.skipped > 0) {
    const names = report.results.filter((result) => result.skipped).map(({ name }) => name)
    output.stderr(`voqalize conformance: --fail-on-skip: ${names.length} scenario(s) skipped: ${names.join(', ')}\n`)
    return 1
  }
  return 0
}

const namesIn = ({ only }: CliArguments['flags']): string[] | undefined => (only ? String(only).split(',') : undefined)

async function test(flags: CliArguments['flags'], defaultTimeoutMs: number): Promise<Report> {
  const text = (name: string): string => (flags[name] as string | undefined) ?? ''
  const [url, keyFile] = [text('brain-url'), text('private-key')]
  const noAuth = flags['no-auth'] === true
  if (url === '') throw new CliError('--brain-url is required (or use --self-test)', true)
  if (!noAuth && keyFile === '') throw new CliError('pass --private-key to sign a token, or --no-auth', true)
  return runSuite(url, {
    privateKeyPem: keyFile === '' ? null : readFileSync(keyFile, 'utf8'),
    // Neither flag: the run asks the brain.
    includeReference: flags['reference'] === true ? true : flags['no-reference'] === true ? false : undefined,
    // A brain that checks no token cannot refuse a bad one.
    includeAuth: !noAuth,
    only: namesIn(flags),
    defaultTimeoutMs,
  })
}

/** Every scenario against the reference brain of the kit: shows that the kit itself works here. */
async function selfTest(defaultTimeoutMs: number): Promise<Report> {
  const { privatePem, publicPem } = generateKeypair()
  await using server = await brainServer(() => new ConformanceBrain(), { publicKeys: publicPem, expectAgent: 'agent_conformance' })
  return await runSuite(server.url, { privateKeyPem: privatePem, includeReference: true, defaultTimeoutMs })
}
