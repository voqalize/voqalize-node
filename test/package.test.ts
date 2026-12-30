/** What the built package loads, and that both `import` and `require` can load it. */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join, sep } from 'node:path'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { REPO_ROOT, RESULTS_DIR } from '../parity/runners/shared.ts'

const { exports } = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as {
  exports: Record<string, string | { types: string; default: string }>
}
/** `['./wire', 'wire/index.js']` for every entry point. */
const ENTRIES = Object.entries(exports).flatMap(([name, to]): [string, string][] =>
  typeof to === 'string' ? [] : [[name, to.default.replace('./dist/', '')]])

let dist = ''
beforeAll(() => {
  mkdirSync(RESULTS_DIR, { recursive: true })
  dist = mkdtempSync(join(RESULTS_DIR, 'dist-'))
  execFileSync(process.execPath, [
    join(REPO_ROOT, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', join(REPO_ROOT, 'tsconfig.build.json'), '--outDir', dist,
  ])
}, 60_000)
afterAll(() => rmSync(dist, { recursive: true }))

const node = (type: 'module' | 'commonjs', code: string): string =>
  execFileSync(process.execPath, [`--input-type=${type}`, '-e', code], { cwd: REPO_ROOT, encoding: 'utf8' })

describe.each(ENTRIES)('%s', (_, file) => {
  /** Every npm package that loading this entry point loads. */
  const loadedBy = (path: string): string[] =>
    JSON.parse(node('module', `
      import { registerHooks } from 'node:module'
      const loaded = new Set()
      registerHooks({ load(url, context, next) { loaded.add(url); return next(url, context) } })
      await import(${JSON.stringify(path)})
      const names = [...loaded].flatMap((url) => /.*\\/node_modules\\/((?:@[^/]+\\/)?[^/]+)\\//.exec(url)?.[1] ?? [])
      console.log(JSON.stringify([...new Set(names)]))`)) as string[]

  test('loads no package but ws and protobuf', () => {
    const others = loadedBy(join(dist, file)).filter((name) => name !== 'ws' && name !== '@bufbuild/protobuf')
    expect(others).toEqual([])
  })

  test('can be required, and gives the names that import gives', () => {
    const path = JSON.stringify(join(dist, file))
    const names = `Object.keys(all).filter((name) => name !== 'module.exports' && name !== '__esModule').sort()`
    const imported = node('module', `const all = await import(${path}); console.log(JSON.stringify(${names}))`)
    const required = node('commonjs', `const all = require(${path}); console.log(JSON.stringify(${names}))`)
    expect(JSON.parse(imported)).not.toEqual([])
    expect(required).toBe(imported)
  })
})

test('the check of what is loaded does see a package', () => {
  const seen = node('module', `
    import { registerHooks } from 'node:module'
    registerHooks({ load(url, context, next) { if (url.includes('/zod/')) console.log('zod'); return next(url, context) } })
    await import('zod')`)
  expect(seen).toContain('zod')
})

test('the published types name no package that a customer may not have', () => {
  const named = readdirSync(dist, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.d.ts'))
    .flatMap((file) =>
      [...readFileSync(join(dist, file), 'utf8').matchAll(/(?:from |import\()['"]([^.'"][^'"]*)['"]/g)].map((match) => [file.split(sep)[0]!, match[1]!] as const))
    .filter(([, name]) => !name.startsWith('node:') && !name.startsWith('@bufbuild/protobuf'))
  expect([...new Set(named.map(([folder, name]) => `${folder}: ${name}`))].sort()).toEqual(['gemini: @google/genai', 'openai: openai'])
})
