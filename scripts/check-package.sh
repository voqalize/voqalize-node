#!/usr/bin/env bash
# Checks what npm would publish: publint, then the packed file installed into an empty project, where
# every entry point must load with import and with require, the kits must be there, the types must
# compile and the command must start.
#
#   scripts/check-package.sh [folder for temporary files]
#   PACK_TO=folder scripts/check-package.sh    keeps the checked file there: a release publishes that one
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d "${1:-${TMPDIR:-/tmp}}/voqalize-package.XXXXXX")"
trap 'rm -rf "$work"' EXIT

cd "$root"
npm run --silent build
node_modules/.bin/publint --strict

npm pack --silent --pack-destination "$work" >/dev/null
packed=("$work"/*.tgz)
mkdir "$work/app"
cd "$work/app"
echo '{ "name": "app", "private": true, "type": "module" }' >package.json
npm install --silent --no-audit --no-fund --ignore-scripts "${packed[0]}"

cat >entries.mjs <<'EOF'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const name = '@voqalize/agent-sdk'
const { exports } = require(`${name}/package.json`)
for (const [path, to] of Object.entries(exports)) {
  if (typeof to === 'string') continue
  const id = name + path.slice(1)
  const imported = Object.keys(await import(id)).length
  const required = Object.keys(require(id)).length
  if (imported === 0 || required === 0) throw new Error(`${id} exports nothing`)
  console.log(`ok  ${id}`)
}
const { KITS_DIR, loadKit, specSchema } = await import(`${name}/stage`)
for (const kit of ['commerce', 'watch']) {
  const { id } = JSON.parse(readFileSync(`${KITS_DIR}/${kit}.json`, 'utf8'))
  if (id !== kit || loadKit(kit).id !== kit) throw new Error(`the kit ${kit} calls itself ${id}`)
}
if (specSchema().title !== 'Stage Spec') throw new Error('the schema of a Stage Spec is another one')
console.log('ok  the kits and the schema')
EOF
node entries.mjs

# The types, for an app that has neither of the two model packages. Node's own types come from here.
cat >app.ts <<'EOF'
import { Brain, runSession, type Session, type UserMessage } from '@voqalize/agent-sdk'
import { runSuite } from '@voqalize/agent-sdk/conformance'
import { loadSpec } from '@voqalize/agent-sdk/stage'
import { tool } from '@voqalize/agent-sdk/voice'
import { WireSerializer } from '@voqalize/agent-sdk/wire'
export class Mine extends Brain {
  override async onUserMessage(session: Session, _msg: UserMessage) { session.end() }
}
export const used = [runSession, runSuite, loadSpec, tool, WireSerializer]
EOF
"$root/node_modules/.bin/tsc" --noEmit --strict --module nodenext --target es2024 --types node \
  --typeRoots "$root/node_modules/@types" app.ts
echo 'ok  the types'

# What npm would change as it publishes, or drop, is not what was checked here. npm looks at a private package not at
# all, so this one is not private.
mkdir "$work/public"
tar -xzf "${packed[0]}" -C "$work/public" --strip-components=1
(cd "$work/public" && npm pkg delete private)
# npm refuses a version that is on npm already, as the one in package.json is between two releases. The copy gets one that
# never goes there, with the real one in it, so that npm still sees how that is written.
(cd "$work/public" && npm pkg set version="$(node -p 'require("./package.json").version')-check")
# The level is said here: `npm run --silent` would pass its own on, and hide the warnings.
if ! output="$(npm publish --dry-run --loglevel notice --ignore-scripts --access public --tag check "$work/public" 2>&1)" ||
  grep 'npm warn' <<<"$output" | grep -v 'requires you to be logged in' >&2; then
  echo "npm would not publish the package as it is" >&2
  tail -n 5 <<<"$output" >&2
  exit 1
fi
echo 'ok  npm takes the manifest as it is'

[ -x node_modules/.bin/voqalize ]
status=0
output="$(node_modules/.bin/voqalize --help 2>&1)" || status=$?
[ -n "$output" ] && [ "$status" -le 2 ]
echo "ok  voqalize --help (exit $status): ${output%%$'\n'*}"

if [ -n "${PACK_TO:-}" ]; then
  mkdir -p "$PACK_TO"
  cp "${packed[0]}" "$PACK_TO/"
fi
