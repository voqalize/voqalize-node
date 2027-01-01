# Releasing

`@voqalize/agent-sdk` has version numbers of its own. `README.md` says which release of the Python SDK it matches.
A release needs the yes of the owner, each time.

## A release

1. In a pull request: set `version` with `npm version --no-git-tag-version 0.1.0`, which changes both `package.json` and
   `package-lock.json`, and give `CHANGELOG.md` a section `## 0.1.0`.
2. Merge it, and tag that commit of `main`:
   ```sh
   git switch main && git pull
   git tag v0.1.0 && git push origin v0.1.0
   ```
3. `.github/workflows/release.yml` checks the version (`scripts/check-release.sh`), runs all of CI again, builds and checks
   the package, and **stages** exactly that file on npm. Nobody can install it yet.
4. A maintainer of the package looks at it and approves it with their second factor, on npmjs.com or with
   `npm stage approve <id>`; `npm stage list @voqalize/agent-sdk` gives the id. Right after the upload npm still says `validating` and refuses
   with 409: wait some minutes. After the approval npm answers 404 for some minutes more. Then it is public, and this version can never be
   published again.

A version such as `0.1.0-rc.1` goes out under the npm tag `next`, so that `npm install @voqalize/agent-sdk` does not give it
to anybody. If a run fails before the last job, correct the cause and use "Re-run failed jobs". A tag that was wrong is
deleted and made anew only when nothing was staged under it.

## How it was set up

Done on 2027-01-01, and needed again only for another package. It takes a person who may publish under `@voqalize` on npm, with two-factor
authentication, and npm 11.15 or later.

1. The environment `npm` in the settings of this repository, for tags `v*` only.
2. npm lets a workflow publish only for a package that exists, so `0.1.0-rc.1` was staged by hand, with the file that the workflow had checked:
   `npm stage publish voqalize-agent-sdk-0.1.0-rc.1.tgz --access public --tag next`. npm then made an empty version `0.0.0-stage` of its own,
   which has the tag `latest` until the first version without `-rc`.
3. The workflow may stage, and never publish by itself:
   ```sh
   npm trust github @voqalize/agent-sdk --file release.yml --repo voqalize/voqalize-node --env npm --allow-stage-publish
   ```
   npm forgets this when no version comes through the workflow **within two days**. Then it must be deleted and made again.

Versions that the workflow stages have npm's proof of where they were built (provenance). The one made by hand has none.

## A new release of the Python SDK

Python decides how this SDK behaves. `.github/workflows/python-release.yml` looks on PyPI every morning. For a new release it
runs `scripts/python-release.sh`, which moves the bench to it, pushes the result as the branch `python-sdk-<version>`, and opens an issue
with what is different now and a link that opens the pull request. It changes no code of the SDK and merges nothing.

To try it without a branch and an issue, start the workflow by hand with a version, or run the script in a clean clone:

```sh
npm ci && scripts/python-release.sh 0.19.0 /tmp/report.md
```
