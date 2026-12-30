/** Callbacks that only look, or answer in some cases, may return nothing. */
import { CueParser, Stage, type StageOptions } from '../../src/stage/index.ts'

export function stages(options: StageOptions) {
  return [
    new Stage({ ...options, onLanded: (landing) => { if (landing.callRef) return 'There it is.' } }),
    new Stage({ ...options, onLanded: () => {} }),
    new Stage({ ...options, resolve: (move, args) => { if (move.id === 'core.show') return args } }),
    new Stage({ ...options, resolve: () => {} }),
  ]
}

export const parser = new CueParser(['show'], { check: (cue) => { if (cue.args.length > 0) return cue } })
