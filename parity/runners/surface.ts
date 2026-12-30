/**
 * Layer 1 of the bench: writes this package's public interface to `parity/surface/node.json`.
 *
 *   node parity/runners/surface.ts                  list and write
 *   node parity/runners/surface.ts --check          fail if the committed file is not what src/ says
 *   node parity/runners/surface.ts --allow-missing  while src/ lacks some of package.json's entry points
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { REPO_ROOT } from './shared.ts'
import { listSurface, renderSurface, SurfaceError } from './surface-lister.ts'

const { values } = parseArgs({ options: { check: { type: 'boolean' }, 'allow-missing': { type: 'boolean' } } })
const output = join(REPO_ROOT, 'parity', 'surface', 'node.json')
try {
  const { surface, missing } = await listSurface(REPO_ROOT, { allowMissing: values['allow-missing'] === true })
  for (const line of missing) console.warn(`not there yet: ${line}`)
  const text = renderSurface(surface)
  if (values.check === true) {
    if (readFileSync(output, 'utf8') !== text) {
      console.error('parity/surface/node.json is not what src/ says: run node parity/runners/surface.ts and commit it')
      process.exitCode = 1
    }
  } else {
    mkdirSync(dirname(output), { recursive: true })
    writeFileSync(output, text)
  }
  const stubs = surface.items.filter((item) => item.stub === true).length
  console.log(`${surface.items.length} items, ${stubs} of them stubs`)
} catch (error) {
  if (!(error instanceof SurfaceError)) throw error
  console.error(error.message)
  process.exitCode = 1
}
