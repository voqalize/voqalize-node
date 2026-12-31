# parity/

The bench that holds the Node SDK to the Python one. **`CONTRACT.md` is the specification**: read the section of the
layer you touch.

| Path | What |
|---|---|
| `PIN`, `python/requirements.txt` | the Python release everything runs against, from PyPI |
| `cases/`, `stage/cases/`, `contract/` | the cases, written by people; `expect` is filled by Python |
| `python/` | Python's side: `surface.py`, `golden.py`, the three runners, `http_bodies.py` and `field_tags.py` (layers 5 and 6), the tests, `checksums.py`; for layer 7 `relay.py` and `brain.py` |
| `gokit/` | a Go module that names Go's published conformance kit, for layer 7. It holds no code |
| `generated/` | what `make generate` writes. Never committed; `generated.sha256` has a checksum of each file |
| `judge/` | the judge, a Go module of its own, and its tests |

## Rules

- **Python is the reference.** A case that Python fails is a wrong case. Never change one to make Node pass.
- **Runners record, the judge decides.** A case that did not run is an error, unless its whole layer is pending.
- Do not commit what Python can produce.
- When you change the judge, break something on purpose: a test or `make selfcheck` must fail.
- Bring the data of a phase when that phase starts (`CONTRACT.md` says from where).
- voqalize/voqalize and voqalize/voqalize-go are only read. Nothing here changes them.

## Before you push

`make -j4 generate`, then `make check test selfcheck lint`. Needs uv and Go 1.26 or later.

## Add or change a case

Write the JSON in the layer's format. Fill `expect` from Python with `.venv/bin/python python/cases_runner.py --record` or
`.venv/bin/python -I python/stage_runner.py --record`, and read what it recorded against what the case claims. A contract
script holds claims instead. Then `make -j4 generate` and `python3 python/checksums.py --record <the files that changed>`.

## Move to a new Python release

Change `PIN`, then the lock:

```sh
echo "voqalize-agent-sdk[gemini,litellm,openai]==$(cut -d= -f3 PIN)" | uv pip compile --python-version 3.12 --universal \
  --generate-hashes --custom-compile-command "see parity/AGENTS.md" - -o python/requirements.txt
```

Generate, keep the old `generated/` beside the new one, read every change, then `python3 python/checksums.py --record`.
`judge/internal/contract/retry.txt` holds the SDK's retry note; a test fails when it is out of date.
