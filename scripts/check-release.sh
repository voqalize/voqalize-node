#!/usr/bin/env bash
# Whether a version may be released: the first job of .github/workflows/release.yml, and safe to run by hand.
#
#   scripts/check-release.sh v0.1.0
#
# Prints the npm tag to publish under: `next` for a version such as 0.1.0-rc.1, and `latest` for any other.
set -euo pipefail
cd "$(dirname "$0")/.."

fail() { echo "check-release: $1" >&2; exit 1; }
field() { node -p "require('./package.json')$1 ?? ''"; }

tag="${1:?usage: scripts/check-release.sh v1.2.3}"
[[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$ ]] || fail "$tag is no tag of a release, such as v1.2.3 or v1.2.3-rc.1"
version="${tag#v}"
[ "$version" = "$(field .version)" ] || fail "the tag says $version, and package.json $(field .version)"
[ "$(node -p "require('./package-lock.json').version")" = "$version" ] || fail "package-lock.json has another version: run npm install"
# It stays there until the owner says yes to a release, so that nothing can be published by accident.
[ "$(field .private)" != true ] || fail 'package.json says "private": true'
grep -qxF "## $version" CHANGELOG.md || fail "CHANGELOG.md has no section \"## $version\""
git merge-base --is-ancestor HEAD origin/main || fail "this commit is not on main"

name="$(field .name)"
found="$(npm view "$name@$version" version 2>&1)" || {
  [[ "$found" == *E404* ]] || fail "npm does not say whether $name@$version exists: $found"
  found=
}
[ -z "$found" ] || fail "$name@$version is on npm already"

case "$version" in *-*) echo next ;; *) echo latest ;; esac
