# Voqalize agent SDK for Node.js

Write the brain of a [Voqalize](https://docs.voqalize.com) voice agent in TypeScript or JavaScript.

**Not ready to use yet.** The core, Stage and the brains for Gemini and OpenAI are written and are being checked against the
Python SDK. The conformance kit is still missing, and nothing is published to npm. Use the
[Python](https://github.com/voqalize/voqalize/tree/main/sdk/python) or
[Go](https://github.com/voqalize/voqalize-go) SDK meanwhile.

It will match `voqalize-agent-sdk` 0.19.0 for Python, and needs Node.js 26.15.1 or later.

## The results of your tools

Let a tool return only what the model needs: it reads the whole result again in every later request. The brains for Gemini and
OpenAI leave out of one result

- each list and object that comes after 1,000,000 values, lists and objects counted. Plain values of a list or an object that is being
  read already stay, so a flat list of numbers is told whole. Places of an array that nobody filled count as well, and after the
  million the rest of such an array is left out;
- each text that is longer than what is left of 16,000,000 characters for the whole result;
- each list and object below 254 levels, the response around the result included.

In its place the model reads that something was left out, such as `[left out: nested too deeply]`. The log then has a warning
with the name of the tool and the limit, and never what was in the result.

A result must be finite: an iterator without an end blocks the process.

## The repository

[AGENTS.md](AGENTS.md) explains the repository, and [doc/progress.md](doc/progress.md) says how far the build is.

Apache-2.0.
