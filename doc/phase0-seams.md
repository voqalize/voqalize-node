# Phase 0 seams: the bench

What the three builders agree on. The shared formats are in `CONTRACT.md` of the shared bench.

## Folders

`sdk/parity/` of voqalize/voqalize keeps the layout the Go repo's `parity/` has today: `CONTRACT.md`, `PIN`,
`surface/python.json`, `golden/frames.json`, `cases/*.json`, `stage/{cases,specs,expected}/`, `contract/*.json`,
`python/*.py`, `brains/python/`, `cmd/{report,relay}`. Python-made data from outside `parity/` goes in `corpora/<name>/`.
Runners find it with `sharedPath()` from `parity/runners/shared.ts`. Until the move is pushed, set
`VOQALIZE_SHARED=/path/to/voqalize-go/parity`.

## The judge's command line

```
report -lang node -overlay parity/differs.yaml -pins parity/pins -map parity/surface.yaml \
       -surface parity/surface/node.json -results parity/results [-out parity/report.md]
```

Shared inputs come from the judge's own folder. `-results` holds one file per layer, in the formats of `CONTRACT.md`:

| Layer | Name in the overlay | Result file |
|---|---|---|
| 1 Interface | `surface` | `-surface` (committed) |
| 2 Wire | `wire` | `wire.json` (the format of "Go golden results") |
| 3 Frames | `frames` | `frames.json` |
| 4 Stage | `stage` | `stage.json` |
| 5 Ready-made brains | `contract` | `contract.json` |
| 6 Tool schemas | `schemas` | `schemas.json` (format decided in phase 2) |
| 7 Whole calls | `calls` | `calls.json` |

Python's own results for the same layers are read from `-python-results` (default `<shared>/results/python/`), written
by the scripts in `sdk/parity/python`.

## The overlay, `parity/differs.yaml`

```yaml
language: node
source: "@voqalize/agent-sdk"        # what a results file's `source` must start with
layers:                              # a layer with no runner yet. Anything not listed here must have results
  wire: {pending: 1, reason: "the codec arrives in phase 1"}
wire:                                # per golden case
  configure_tts_language_hi: {part: encode, status: left_out, reason: "..."}
frames:                              # per case: an approved difference, pinned in pins/frames/<name>.json
  teardown_on_end: {reason: "..."}
stage: {}
contract:                            # per script and engine, pinned in pins/contract/<name>.<engine>.json
  some_script: {gemini: {reason: "..."}}
  a_sync_tool_is_refused: {left_out: {reason: "..."}}
```

A case or script missing from a results file is an error, and so is a `pending` list inside one, unless the whole
layer is pending. A results file for a layer marked pending is an error too: remove the mark.

## The interface map, `parity/surface.yaml`

The Go file's format with neutral words: `items` keyed by Python id, `node` for the target id, status `same`,
`differs`, `pending` or `left_out`; `node_only` for names Python does not have. The target key is the language name.

`parity/surface/node.json` has the schema of "Surface JSON" plus one optional field, `stub: true`, on a function,
method or property whose body calls `notImplemented(...)`. Rules that follow from it:

- an entry whose target exists and is a stub must be `pending`, with its phase; `same` or `differs` there is an error;
- a `pending` entry whose target exists and is not a stub is an error;
- a `pending` entry may name a target that does not exist yet.
- `stub: true` may also stand on a `class` (its constructor calls `notImplemented`), `constant`, `cli_command` or
  `cli_flag`;
- a `node_only` entry may carry `phase`: its target is missing, or it or something under it is a stub. Without
  `phase` the target must exist and hold no stub. A `phase` on a finished target is an error.
- a `same` constant or enum value must have the `value` Python has. One that cannot carry a value says why in `value_ok`,
  and a test of its own compares it.

Command-line flags use the Go lister's signature format: `names=-o,--out type=string default=""`.

Node ids are `<entry point>.<Name>[.<member>]`: the package root is `voqalize`, the others `voqalize/wire`,
`voqalize/stage` and so on. Command-line items are `cli:voqalize ...`, as in Python.

| Python kind | Node kinds allowed without `kind_ok` |
|---|---|
| `module` | `module` |
| `class`, `struct`, `enum`, `exception`, `type`, `interface` | `class`, `interface`, `type`, `enum`, `exception` |
| `method`, `function` | `method`, `function`; `field`, `attribute` or `constant` marked callable (signature is a function) |
| `field`, `attribute` | `field`, `attribute`, `constant` |
| `constant`, `enum_value` | `constant`, `enum_value`, `attribute` |
| `cli_command`, `cli_flag` | the same kind |

An `as const` object with a type of the same name (`ErrorCode`) is one item of kind `enum`, its members `enum_value`.
A getter is an `attribute`.
