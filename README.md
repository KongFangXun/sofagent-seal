<p align="center">
  <img src="./sofagent.png" alt="sofagent logo" width="120" />
</p>

# sofagent-seal

Continuous audit engine around git diff: intercepts, records, cannot be altered. [中文](README_CN.md)

## 1. What this is

seal audits what an agent changed, against git diff. Deterministic rules only: no model, no probability, no verdict
beyond a rule hit. A hit exits 2 in milliseconds, stateless.

With `--record`, every verdict enters a chain. With a key (`SEAL_HMAC_KEY` or `SEAL_HMAC_KEY_FILE`) it is an HMAC
chain; without one it degrades to an unsigned chain that proves structure, not that content was untouched.
seal validates against the schema defined in S1M and stamps; it holds no schema of its own.

## 2. Quickstart

Needs Node >= 24 and git; zero runtime dependencies. From the repo root:

```sh
npm install && npm run build
node dist/cli.js doctor
node dist/cli.js check          # rc=2 blocks; zero coverage is also rc=2
node dist/cli.js trail --verify # ok / tampered / unverifiable / insufficient
python3 toy/run.py              # under 30s
```

Exit codes: `0` green · `2` block, chain failure or zero coverage · `1` usage/runtime error.
Zero coverage = 0/16 surfaces. Other bounds: §3 Known limitations in the [changelog](changelog/v1/v1.0.0.md).

Any file with NUL bytes is blocked as unmeasurable — binary assets such as `logo.png` included, tracked or not.

Reader paths:

- Integrator: [integration](docs/integration.md), then [s1a-bridge](docs/s1a-bridge.md).
- Auditor: [16-surfaces](docs/16-surfaces.md), then [three-phase](docs/three-phase.md).

## 3. Family

[sofagent](https://github.com/KongFangXun/sofagent) · [s1a](https://github.com/KongFangXun/sofagent-s1a) ·
[seal](https://github.com/KongFangXun/sofagent-seal) · [s1m](https://github.com/KongFangXun/sofagent-s1m) ·
[ratchet](https://github.com/KongFangXun/sofagent-ratchet) · [fdeing](https://github.com/KongFangXun/sofagent-fdeing).
S1A = S1M + SEAL; FDEing is the methodology, RATCHET the driver — neither is a summand.
Names and scope: [`FAMILY.md`](https://github.com/KongFangXun/sofagent/blob/main/FAMILY.md).

## 4. Limits and next steps

Known limits, summarised; the full ten are in [changelog/v1/v1.0.0.md](changelog/v1/v1.0.0.md). Without a key the
chain is unsigned. Tail deletion and whole-ledger rollback cannot be detected. Fingerprints embed absolute paths.
JSON key order matters. `--record` stores non-pass verdicts only. Ignored files are skipped. Declaration files are
repo-local. Encoded-candidate scanning has a per-window cap. The regex guard is a shape check: fewer than 6 consecutive
variable quantifiers is not covered, and long inputs can hang for seconds to minutes.

- Rules: [data/rules/](data/rules/). Maintainers: [AGENTS.md](AGENTS.md).
  Contribution: [CONTRIBUTING.md](CONTRIBUTING.md).

MITNC-1.1 licensed (source-available, not OSI open source); see `LICENSE` and `PATENTS`.
