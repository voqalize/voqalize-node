import { notImplemented } from './internal/not-implemented.ts'
import type { Doc } from './types.ts'

class DocImpl implements Doc {
  readonly title = 'a doc'
  get pages(): number {
    return notImplemented('Doc.pages')
  }
  save(_path: string): Promise<void> {
    return notImplemented('Doc.save')
  }
  close(): void {}
  *[Symbol.iterator](): Iterator<string> {}
}

export class DocHolder {
  readonly doc: Doc = new DocImpl()
}
