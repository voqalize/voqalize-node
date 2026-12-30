import { spawnSync } from 'node:child_process'
import { expect, test } from 'vitest'

const run = (body: string) => {
  const script = `
    import { startGuard } from ${JSON.stringify(new URL('settle-guard.ts', import.meta.url).href)}
    const guard = startGuard(1500)
    guard.enter('the stuck case')
    ${body}`
  return spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 30_000 })
}

test('a promise chain that feeds itself is stopped, and the case is named', { timeout: 40_000 }, () => {
  const { signal, stderr } = run('while (true) await null')
  expect(signal).toBe('SIGKILL')
  expect(stderr).toContain('the stuck case: the event loop has been blocked for 1.5 s')
})

test('a runner that is alive is left alone, and the guard does not keep it running', { timeout: 40_000 }, () => {
  const alive = run(`
    const until = Date.now() + 2500
    while (Date.now() < until) await new Promise((resolve) => setImmediate(resolve))
    await guard.stop()
    console.log('done')`)
  expect([alive.status, alive.stdout]).toEqual([0, 'done\n'])
})
