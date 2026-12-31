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
PARTS = python-tests surface golden frames stage contract types app-events reference pyjson brainjwt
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
types:
	$(PY) python/types_gen.py
app-events:
	$(PY) python/app_events_gen.py
# For unit tests: what Python's reference brain does, what Python's JSON does, and which tokens it takes.
pyjson:
	$(PY) -I python/pyjson.py
brainjwt:
	$(PY) -I python/brainjwt.py
reference:
	$(PY) -I python/reference.py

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
