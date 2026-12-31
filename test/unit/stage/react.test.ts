/**
 * Port of `unit/stage/test_react.py`: what the visitor does on the page, and how much the agent makes of it. An event
 * is kept silently, or is a line for the next turn, or the agent may remark on it once they are quiet, now and then.
 */
import { expect, test } from 'vitest'
import { loadSpec, Mirror, REACT_GAP_MS } from '../../../src/stage/index.ts'
import { refused, type Document } from '../../support/stage-spec.ts'
import { makeStage, pageEvent, stageEvent } from '../../support/stage.ts'

const FORM_EVENT = {
  id: 'form.changed', slice: 'form', op: 'set', react: 'speak',
  note: '{by} filled part of the form; {missing} fields left',
  ask: 'If they stopped with {missing} fields left, offer to help with them.',
}
const SPEC: Document = {
  stage: 1,
  id: 'shop',
  moves: [],
  slices: [
    { id: 'form', fields: [{ name: 'filled', type: 'array' }, { name: 'missing', type: 'integer' }] },
    { id: 'view', fields: [{ name: 'label' }] },
  ],
  events: [FORM_EVENT, { id: 'view.changed', slice: 'view', op: 'set', note: '{by} is reading {label}', react: 'silent' }],
}

const make = () => makeStage({ moves: [], mirror: new Mirror(loadSpec(SPEC)) })
const form = (missing: number, by: 'visitor' | 'agent' = 'visitor') => pageEvent('form.changed', { filled: ['name'], missing }, by)

test('a silent event is kept and never said', () => {
  const { stage } = make()
  expect(stage.handle(pageEvent('view.changed', { label: 'Our rooms' }))).toMatchObject({ type: 'folded', note: null, ask: null })
  expect(stage.mirror?.value('view')).toEqual({ label: 'Our rooms' })
  expect(stage.reaction()).toBeNull()
})

test("the visitor's act may be spoken about once they are quiet, and now and then", () => {
  const { stage, clock } = make()
  const ask = 'If they stopped with 3 fields left, offer to help with them.'
  expect(stage.handle(form(3))).toMatchObject({ note: '[The visitor filled part of the form; 3 fields left]', ask })
  expect(stage.takeReaction()).toBe(ask)
  expect(stage.reaction()).toBeNull()
  // Another act soon after: kept for later.
  clock.ms += 5_000
  stage.handle(form(2))
  expect(stage.takeReaction()).toBeNull()
  clock.ms += REACT_GAP_MS - 5_001
  expect(stage.reaction()).toBeNull()
  clock.ms += 1
  expect(stage.reaction()).toBe(ask.replace('3', '2'))
  expect(stage.takeReaction()).toBe(ask.replace('3', '2'))
  // Said once, however long they stay quiet.
  clock.ms += REACT_GAP_MS
  expect(stage.reaction()).toBeNull()
})

test("the agent's own act and the visitor's words are never spoken about", () => {
  const { stage } = make()
  stage.handle(form(3, 'agent'))
  expect(stage.reaction()).toBeNull()
  stage.handle(form(1))
  stage.visitorSpoke()
  expect(stage.reaction()).toBeNull()
})

test('speak needs an ask, and only speak takes one', () => {
  const why = (change: Document): string => refused({ ...SPEC, events: [{ ...FORM_EVENT, ...change }] })
  expect(why({ ask: '' })).toContain('say what about')
  expect(why({ react: 'note' })).toContain("only for react 'speak'")
  expect(why({ ask: 'Read back {email}.' })).toContain('names {email}')
})

test('by default an event is a line and nothing more', () => {
  const spec = loadSpec({ ...SPEC, events: [{ id: 'form.changed', slice: 'form', note: '{by} typed' }] })
  expect(new Mirror(spec).fold(form(1).payload)).toMatchObject({ note: '[The visitor typed]', ask: null })
})

test('a site takes the watch kit and chooses what speaks', () => {
  const ask = 'If they paused with {left} fields left, offer to help.'
  const spec = loadSpec({
    stage: 1, id: 'lodge', kits: [{ id: 'watch', major: 1, events: { 'form.changed': { react: 'speak', ask } } }],
  })
  expect([spec.event('view.changed')?.react, spec.event('form.changed')?.react]).toEqual(['silent', 'speak'])
  expect(loadSpec(JSON.stringify(spec))).toEqual(spec)
  const { stage } = makeStage({ moves: spec.moveSet(), mirror: new Mirror(spec) })
  const data = { form: 'Enquiry', filled: ['name'], missing: ['email'], left: 1, done: false }
  expect(stage.handle(pageEvent('form.changed', data))).toMatchObject({ note: '[The visitor is filling in Enquiry: 1 required fields left]' })
  expect(stage.takeReaction()).toBe('If they paused with 1 fields left, offer to help.')
  expect(refused({ stage: 1, id: 'x', kits: [{ id: 'watch', major: 1, events: { nope: { react: 'note' } } }] })).toContain('has no event')
})

/** Of `unit/stage/test_kits.py`. */
test('an event of a kit folds into its slice', () => {
  const mirror = new Mirror(loadSpec({ stage: 1, id: 'shop', kits: [{ id: 'commerce', major: 1 }] }))
  const folded = mirror.fold(stageEvent('listing.filtered', { path: '/s', title: 'Sábanas', count: 9 }))
  expect(folded?.note).toBe("[The visitor changed the listing's filters: 9 products]")
})
