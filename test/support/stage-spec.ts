/** Specs that several tests of Stage's spec use, and what a refused one says. */
import { loadSpec } from '../../src/stage/index.ts'

export type Document = Record<string, unknown>

export const SHOW: Document = {
  id: 'core.show', verb: 'show', class: 'look',
  args: [{ name: 'target', doc: 'A heading, as the page writes it: "Rooms".' }],
  say: '{show: Heading} scrolls to it.',
}

/** `SPEC` of Python's `test_spec.py`. */
export const SHOP: Document = {
  $schema: 'stage.schema.json',
  stage: 1,
  id: 'shop',
  languages: ['en', 'es'],
  moves: [
    SHOW,
    {
      id: 'shop.filter', class: 'reversible',
      args: [
        { name: 'category_path' },
        { name: 'color', type: 'array', optional: true },
        { name: 'sort', enum: ['price_asc', 'price_desc'], optional: true },
        { name: 'qty', type: 'integer', default: 1 },
      ],
      claims: ['filtering the * listing'], objects: ['filter', 'filtro'],
      doc: 'Filter a listing.', notes: ['Note 1: why it is so.'],
    },
    { id: 'shop.checkout', class: 'confirmed' },
  ],
}

export const shop = (more: Document = {}): Document => ({ ...SHOP, ...more })
export const small = (more: Document = {}): Document => ({ stage: 1, id: 'shop', ...more })

/** What `loadSpec` says about a spec that it refuses. */
export function refused(document: Document | string): string {
  try {
    loadSpec(document)
  } catch (error) {
    if (error instanceof RangeError) return error.message
    throw error
  }
  throw new Error('the spec was taken')
}
