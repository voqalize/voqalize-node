# The bench without a line of the SDK: Python's side and the judge. Run these in parity/. See AGENTS.md.
#
#   make -j4 generate
#                    run the pinned Python SDK: writes generated/, which is never committed
#   make check       generated/ is what generated.sha256 says
#   make test        the judge's own tests (needs generated/)
#   make selfcheck   the judge finds Python the same as itself, and finds every spoiled copy (needs generated/)
#   make lint        ruff and gofmt

UV     ?= uv
PYTHON ?= 3.12
PY     := .venv/bin/python
RUFF   := $(UV) tool run ruff@0.15.22

export PYTHONDONTWRITEBYTECODE = 1

.PHONY: generate check test selfcheck lint

# Rebuilt when the pinned requirements change.
.venv/.installed: python/requirements.txt PIN
	$(UV) venv --allow-existing --python $(PYTHON) .venv
	$(UV) pip install --python $(PY) --require-hashes -r python/requirements.txt
	touch $@

# Its parts do not depend on each other: make -j4 generate. A case runner runs twice, because it fails on a
# case that Python does not pass only without --write.
PARTS = python-tests surface golden frames stage contract http schemas gemini-requests openai-requests tool-output types app-events reference conformance-texts pyjson brainjwt text-rules stage-gen stage-specs stage-random cues tool-args
.PHONY: $(PARTS)
generate: $(PARTS)
$(PARTS): .venv/.installed

python-tests:
	$(PY) -I python/test_runners.py
	$(PY) -I python/test_checksums.py
	$(PY) -I python/test_relay.py
surface:
	$(PY) python/surface.py
golden:
	$(PY) python/golden.py
frames:
	$(PY) python/cases_runner.py > /dev/null
	$(PY) python/cases_runner.py --write > /dev/null
# Not the folder of that name.
stage:
	$(PY) -I python/stage_runner.py > /dev/null
	$(PY) -I python/stage_runner.py --write > /dev/null
contract:
	$(PY) -I python/contract_runner.py --write > /dev/null
http:
	$(PY) -I python/http_bodies.py
schemas:
	$(PY) -I python/field_tags.py
gemini-requests:
	$(PY) -I python/gemini_requests.py
openai-requests:
	$(PY) -I python/openai_requests.py
# What a tool's result and its arguments are to the model.
tool-output:
	$(PY) -I python/tool_output.py
types:
	$(PY) python/types_gen.py
app-events:
	$(PY) python/app_events_gen.py
# Which arguments a tool takes, for unit tests.
tool-args:
	$(PY) -I python/tool_args.py
# For unit tests: what Python's reference brain does, what Python's JSON does, which tokens it takes, and
# what it does with text.
pyjson:
	$(PY) -I python/pyjson.py
brainjwt:
	$(PY) -I python/brainjwt.py
text-rules:
	$(PY) -I python/text_rules.py
# What `voqalize stage` writes for each spec in stage/specs/, and what Python makes of broken specs.
stage-gen:
	$(PY) -I python/stage_gen.py
stage-specs:
	$(PY) -I python/stage_specs.py
# What Python's Stage does in random cases.
stage-random:
	$(PY) -I python/stage_random.py
# What Python's cue parser does with texts cut into chunks.
cues:
	$(PY) -I python/cues.py
reference:
	$(PY) -I python/reference.py
# What the kit's report and checks print, and the URL it dials.
conformance-texts:
	$(PY) -I python/conformance_texts.py

check:
	python3 python/checksums.py

test:
	cd judge && go vet ./... && go test ./...

selfcheck:
	cd judge && go run ./cmd/selfcheck

lint:
	$(RUFF) check python
	$(RUFF) format --check python
	@# In two steps: a missing gofmt lists nothing, and must not pass for that.
	@files=$$(gofmt -l judge) || exit 1; test -z "$$files" || { echo "gofmt: $$files"; exit 1; }
