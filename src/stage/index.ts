/**
 * `@voqalize/agent-sdk/stage`: an agent that shows things on the caller's screen while it talks.
 * Describe what your page can do in a Stage Spec, load it with `loadSpec`, and give its moves to a
 * `Stage`.
 */
export { checkSpec, Finding, PROMPT_BUDGET_TOKENS } from './check.ts'
export {
  AT_CHARS,
  CueParser,
  MAX_ARG,
  MAX_CUE,
  RELEASE_CHARS,
  RELEASE_TOKENS,
  sentences,
  type AutoCue,
  type AutoCues,
  type CheckCue,
  type CueParserOptions,
  type RawCue,
} from './cues.ts'
export {
  CUE_WAIT_MS,
  FINISHED_KEEP_MS,
  HOLDING_LINE_MS,
  LANDED_AFTER_RESULT_MS,
  LANDING_FLOOR_MS,
  LANDING_LINE_KEEP_MS,
  landedAsk,
  Refused,
  RESULT_TIMEOUTS_MS,
  Stage,
  type ArgValue,
  type Dropped,
  type Landing,
  type OnDrop,
  type OnLanded,
  type OnProgress,
  type OnUnkept,
  type Resolve,
  type Running,
  type StageOptions,
  type Unkept,
} from './director.ts'
export { pageSpec, renderBrain, renderJson, renderPrompt, renderTypescript } from './generate.ts'
export { fold, matchLabel, OVERLAP, tokens } from './labels.ts'
export {
  STAGE_CONTRACT,
  StageCue,
  StageMove,
  StagePageEvents,
  type By,
  type Fired,
  type Outcome,
  type Phase,
  type Refusal,
  type StageEvent,
  type StageHello,
  type StageProgress,
  type StageResult,
} from './messages.ts'
export { Mirror, type Folded } from './mirror.ts'
export { MAX_ARGS, MAX_TOOL_ARGS, Move, MoveSet } from './moves.ts'
export { cueable, MoveClass, POLICY, type Delivery, type Policy } from './policy.ts'
export { CLAIM_GAP, claimIn, promiseIn, VERB_REACH } from './promises.ts'
export {
  KITS_DIR,
  loadKit,
  loadSpec,
  PLUGIN_CLASSES,
  PLUGIN_DEADLINES_MS,
  REACT_GAP_MS,
  REACT_QUIET_MS,
  SPEC_VERSION,
  specSchema,
  WINDOW,
  type ArgSpec,
  type EventSpec,
  type FieldSpec,
  type ItemSpec,
  type KitSpec,
  type KitUse,
  type MoveSpec,
  type PluginSide,
  type PluginSpec,
  type Reaction,
  type Scalar,
  type SliceSpec,
  type StageSpec,
  type Value,
} from './spec.ts'
