#!/usr/bin/env bash
# Moves the bench to another release of the Python SDK, as far as a script can. .github/workflows/python-release.yml runs
# it and opens a pull request; a person then builds what is new and looks at every difference.
#
#   scripts/python-release.sh 0.19.0 report.md
#
# It changes the two pins, the lock of Python's packages, the proto with the code made from it, and the checksums of the
# generated data. It never touches src/ beyond that, a case, an approved difference or the map of names.
# report.md says what changed and what is left to do. Needs uv, `npm ci`, and the network.
set -euo pipefail
cd "$(dirname "$0")/.."

version="${1:?usage: scripts/python-release.sh <version> <report.md>}"
report="$(realpath -m "${2:?usage: scripts/python-release.sh <version> <report.md>}")"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "python-release: $version is no version" >&2; exit 2; }
old="$(cut -d= -f3 parity/PIN)"
tag="python-sdk-v$version"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

cp parity/generated.sha256 "$work/before.sha256"
curl --fail --silent --show-error --location --output "$work/frames.proto" \
  "https://raw.githubusercontent.com/voqalize/voqalize/$tag/proto/voqalize/frames/frames.proto"

echo "voqalize-agent-sdk==$version" >parity/PIN
echo "voqalize-agent-sdk[gemini,litellm,openai]==$version" | uv pip compile --quiet --python-version 3.12 --universal \
  --generate-hashes --custom-compile-command "see parity/AGENTS.md" - -o parity/python/requirements.txt

proto='is the same'
cmp --silent "$work/frames.proto" proto/voqalize/frames/frames.proto || proto='**changed**: read its diff first'
cp "$work/frames.proto" proto/voqalize/frames/frames.proto
echo "$tag" >proto/PIN
scripts/generate-proto.sh

# A step that fails is part of the news, so the script goes on and the report says so.
results=()
logs=()
step() {
  local name="$1" log="$work/step.log"
  shift
  if "$@" >"$log" 2>&1; then
    results+=("| $name | passes |")
  else
    results+=("| $name | **fails** |")
    # Without colours, and without what would end the block that it stands in.
    logs+=("<details><summary>$name: the end of its output</summary>" '' '```text'
      "$(sed -E 's/\x1b\[[0-9;]*m//g; s/```//g' "$log" | grep -vE '^(INFO|DEBUG|WARNING) ' | tail -n 40 | cut -c1-300)" '```' '' '</details>' '')
    echo "--- $name failed" >&2
    tail -n 40 "$log" >&2
  fi
}
rm -rf parity/generated
step 'Python passes every case of the bench' make -C parity -j4 --keep-going generate
step 'The checksums are recorded' python3 parity/python/checksums.py --record
step 'Types' npm run typecheck
step 'Every name of Python is in the map' npm run parity:surface
step "The judge's tests" make -C parity test
step 'The unit tests' npm test
step 'Whole calls' npm run parity:calls
step 'Node does what Python does' npm run parity:judge

{
  echo "The Python SDK has a new release: **$version**. The bench runs against $old until this is merged."
  echo
  echo "- [What changed in Python](https://github.com/voqalize/voqalize/compare/python-sdk-v$old...$tag)"
  echo "- The wire definition $proto."
  echo
  echo '| Step | Result |'
  echo '|---|---|'
  printf '%s\n' "${results[@]}"
  echo
  echo '**What Python writes now, and did not before**'
  echo
  # From the files and not from the checksums: those are recorded only when every file is there.
  (cd parity/generated && find . -type f -printf '%P\n' | sort | xargs sha256sum) >"$work/after.sha256"
  while read -r sum name; do
    grep -q "^$sum  $name\$" "$work/before.sha256" || echo "- \`$name\`"
  done <"$work/after.sha256" >"$work/changed"
  while read -r _ name; do
    [ -f "parity/generated/$name" ] || echo "- \`$name\`: **not written**, its step failed"
  done < <(tail -n +2 "$work/before.sha256") >>"$work/changed"
  if [ -s "$work/changed" ]; then cat "$work/changed"; else echo 'Nothing: every generated file is the same.'; fi
  echo
  echo '**Left for a person**'
  echo
  echo '- [ ] Read the Python diff, and build what is new.'
  echo '- [ ] Look at each generated file that changed: `parity/AGENTS.md`, "Move to a new Python release".'
  echo '- [ ] A new difference from Python needs the yes of the owner. Never weaken a case.'
  echo '- [ ] Name the new version in `README.md`, `AGENTS.md` and `CHANGELOG.md`.'
  echo
  printf '%s\n' "${logs[@]}"
  echo 'GitHub starts no checks for a pull request that a workflow opened. Close it and open it again to start them.'
} >"$report"
