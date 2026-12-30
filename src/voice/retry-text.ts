/**
 * What a ready-made brain tells the model when it wrote a function call as text, before it asks once
 * more. For a brain that connects its own model and overrides `retryNoteTurn`. The wording may
 * change between versions, so use this constant and do not copy the text.
 */
export const RETRY_TEXT =
  'Your last reply tried to call a function but wrote the call as text, or wrote it malformed. No function ran, and the user heard none of that text: only the words before it, if there were any, which are above as your own. Make the call through function calling now, or answer in speech, and do not say again what was already said. Do not mention this note.'
