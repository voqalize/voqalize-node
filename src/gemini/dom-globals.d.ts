/**
 * Two names of the browser's types that `@google/genai` 3.12.0 uses in its own declarations and
 * `@types/node` does not declare as globals. Only our compiler reads this file: nothing in `dist/`
 * refers to it.
 */
type HeadersInit = NonNullable<RequestInit['headers']>
type RequestInfo = string | URL | Request
