/** Every TypeScript example in README.md and doc/guide compiles against the SDK, and every link inside the repository leads somewhere. */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const DOCS = ['README.md', 'doc/releasing.md', ...readdirSync(join(ROOT, 'doc/guide')).map((name) => `doc/guide/${name}`)]
const read = (name: string): string => readFileSync(join(ROOT, name), 'utf8')

test('every example compiles', () => {
  // In the repository, so that the packages of the examples are found.
  const work = mkdtempSync(join(ROOT, 'node_modules/.docs-'))
  try {
    let examples = 0
    for (const doc of DOCS) {
      const folder = join(work, doc.replaceAll(/[/.]/g, '-'))
      mkdirSync(folder)
      for (const [, code = ''] of read(doc).matchAll(/^```ts\n(.*?)^```$/gms)) {
        // Those with a name can import each other, within one page.
        const name = /^\/\/ ([\w-]+\.ts)\n/.exec(code)?.[1] ?? `example-${examples}.ts`
        expect(existsSync(join(folder, name)), `${doc} has two files ${name}`).toBe(false)
        writeFileSync(join(folder, name), `${code}\nexport {}\n`)
        examples++
      }
    }
    expect(examples).toBeGreaterThan(10)
    const src = relative(work, join(ROOT, 'src'))
    writeFileSync(join(work, 'tsconfig.json'), JSON.stringify({
      extends: relative(work, join(ROOT, 'tsconfig.base.json')),
      compilerOptions: {
        // As a new project has it, and not as strict as ours.
        noEmit: true, skipLibCheck: true, noUnusedLocals: false, noUnusedParameters: false, noPropertyAccessFromIndexSignature: false, types: ['node'], rootDir: relative(work, ROOT),
        paths: { '@voqalize/agent-sdk': [`${src}/index.ts`], '@voqalize/agent-sdk/*': [`${src}/*/index.ts`] },
      },
      include: ['**/*.ts'],
    }))
    const { stdout, status } = spawnSync(join(ROOT, 'node_modules/.bin/tsc'), ['-p', work], { cwd: work, encoding: 'utf8' })
    expect(stdout).toBe('')
    expect(status).toBe(0)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}, 60_000)

test('every link inside the repository leads somewhere', () => {
  const headings = (name: string): string[] => [...read(name).matchAll(/^#+ (.*)$/gm)]
    .map(([, text = '']) => text.toLowerCase().replaceAll(/[^\p{L}\p{N} _-]/gu, '').replaceAll(' ', '-'))
  const dead: string[] = []
  for (const doc of DOCS) {
    for (const [, to = ''] of read(doc).matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^https?:/.test(to)) continue
      const [path = '', anchor] = to.split('#')
      const target = path === '' ? doc : relative(ROOT, join(ROOT, dirname(doc), path))
      if (!existsSync(join(ROOT, target)) || (anchor !== undefined && !headings(target).includes(anchor))) dead.push(`${doc}: ${to}`)
    }
  }
  expect(dead).toEqual([])
})
