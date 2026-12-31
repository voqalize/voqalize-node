/** The guard of a release, `scripts/check-release.sh`, in a small repository of its own and with an npm that the test plays. */
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, expect, test } from 'vitest'

const SCRIPT = fileURLToPath(new URL('../scripts/check-release.sh', import.meta.url))
let root: string
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'check-release-')) })
afterEach(() => rmSync(root, { recursive: true, force: true }))

const NOT_THERE = 'echo "npm error code E404" >&2; exit 1'

interface Repo {
  version?: string
  locked?: string
  isPrivate?: boolean
  changelog?: string
  /** What `npm view` does. */
  npm?: string
  /** A commit that main does not have. */
  isAhead?: boolean
}

function check(tag: string, repo: Repo = {}): { status: number | null; out: string; error: string } {
  const { version = '1.2.0', locked = version, isPrivate = false, changelog = `## ${version}`, npm = NOT_THERE, isAhead = false } = repo
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: root })
  for (const folder of ['scripts', 'bin']) mkdirSync(join(root, folder))
  copyFileSync(SCRIPT, join(root, 'scripts/check-release.sh'))
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: '@voqalize/agent-sdk', version, ...(isPrivate && { private: true }) }))
  writeFileSync(join(root, 'package-lock.json'), JSON.stringify({ version: locked }))
  writeFileSync(join(root, 'CHANGELOG.md'), `# Changelog\n\n${changelog}\n`)
  writeFileSync(join(root, 'bin/npm'), `#!/bin/sh\n${npm}\n`)
  chmodSync(join(root, 'bin/npm'), 0o755)
  git('init', '--quiet')
  git('add', '-A')
  git('commit', '--quiet', '-m', 'one')
  git('update-ref', 'refs/remotes/origin/main', 'HEAD')
  if (isAhead) git('commit', '--quiet', '--allow-empty', '-m', 'two')
  const { status, stdout, stderr } = spawnSync('bash', [join(root, 'scripts/check-release.sh'), tag], {
    encoding: 'utf8', env: { ...process.env, PATH: `${join(root, 'bin')}${delimiter}${process.env['PATH']}` },
  })
  return { status, out: stdout.trim(), error: stderr.trim() }
}

test.each([['1.2.0', 'latest'], ['1.2.0-rc.1', 'next']])('%s goes out as %s', (version, tag) => {
  expect(check(`v${version}`, { version })).toEqual({ status: 0, out: tag, error: '' })
})

test.each<[string, string, Repo, string]>([
  ['a tag that is no version', 'v1.2', {}, 'v1.2 is no tag of a release'],
  ['another version in package.json', 'v1.2.1', {}, 'the tag says 1.2.1, and package.json 1.2.0'],
  ['another version in the lock', 'v1.2.0', { locked: '1.1.0' }, 'package-lock.json has another version'],
  ['a private package, which waits for the owner', 'v1.2.0', { isPrivate: true }, '"private": true'],
  ['a changelog without the version', 'v1.2.0', { changelog: '## Unreleased' }, 'no section "## 1.2.0"'],
  ['a changelog with a longer version only', 'v1.2.0', { changelog: '## 1.2.0-rc.1' }, 'no section "## 1.2.0"'],
  ['a commit that is not on main', 'v1.2.0', { isAhead: true }, 'not on main'],
  ['a version that npm has', 'v1.2.0', { npm: 'echo 1.2.0' }, 'is on npm already'],
  ['an npm that does not answer', 'v1.2.0', { npm: 'echo ETIMEDOUT >&2; exit 1' }, 'npm does not say'],
])('refuses %s', (_, tag, repo, reason) => {
  const { status, out, error } = check(tag, repo)
  expect([status, out]).toEqual([1, ''])
  expect(error).toContain(reason)
})
