# Releasing

`@voqalize/agent-sdk` has version numbers of its own. `README.md` says which release of the Python SDK it matches.
A release needs the yes of the owner, each time.

## A release

1. In a pull request: set `version` with `npm version --no-git-tag-version 0.1.0`, which changes both `package.json` and
   `package-lock.json`, and give `CHANGELOG.md` a section `## 0.1.0`. The first time, also take `"private": true` out of
   `package.json`: it is there so that nothing can be published by accident.
2. Merge it, and tag that commit of `main`:
   ```sh
   git switch main && git pull
   git tag v0.1.0 && git push origin v0.1.0
   ```
3. `.github/workflows/release.yml` checks the version (`scripts/check-release.sh`), runs all of CI again, builds and checks
   the package, and **stages** exactly that file on npm. Nobody can install it yet.
4. A maintainer of the package looks at it and approves it with their second factor, on npmjs.com or with
   `npm stage approve <id>`. Now it is public, and this version can never be published again.

A version such as `0.1.0-rc.1` goes out under the npm tag `next`, so that `npm install @voqalize/agent-sdk` does not give it
to anybody. If a run fails before the last job, correct the cause and use "Re-run failed jobs". A tag that was wrong is
deleted and made anew only when nothing was staged under it.

## Once, before the first release

It takes a person who may publish under `@voqalize` on npm, with two-factor authentication, and npm 11.15 or later. npm lets a
workflow publish only for a package that exists, so the first version goes up by hand:

1. On GitHub, make the environment `npm` in the settings of this repository, and allow it for tags `v*` only.
2. Follow steps 1 and 2 above with the version `0.1.0-rc.1`. The workflow then does everything but the last job, which npm
   refuses. Take the file that it checked: the artifact `package` of that run.
3. By hand, with that file: `npm login`, then `npm stage publish voqalize-agent-sdk-0.1.0-rc.1.tgz --access public --tag next`,
   and approve it.
4. Let this workflow publish from now on. It may only stage, never publish by itself:
   ```sh
   npm trust github @voqalize/agent-sdk --file release.yml --repo voqalize/voqalize-node --env npm --allow-stage-publish
   ```
5. **Within two days** release `0.1.0-rc.2` through the workflow, or npm forgets that setting and step 4 must be done again.

Versions that the workflow stages have npm's proof of where they were built (provenance). The one made by hand has none.

## A new release of the Python SDK

Python decides how this SDK behaves. `.github/workflows/python-release.yml` looks on PyPI every morning. For a new release it
runs `scripts/python-release.sh`, which moves the bench to it, and opens a draft pull request with what is different now. It
changes no code of the SDK and merges nothing.

To try it without a pull request, start the workflow by hand with a version, or run the script in a clean clone:

```sh
npm ci && scripts/python-release.sh 0.19.0 /tmp/report.md
```

The workflow can open its pull request only when "Allow GitHub Actions to create and approve pull requests" is on, in the
settings of this repository under Actions.
