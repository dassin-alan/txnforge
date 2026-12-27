# TxnForge

**Can two valid writes leave nobody on call?** [Case study and design decisions](docs/engineering.md) · [Project origins](PROVENANCE.md) · [CI runs](https://github.com/dassin-alan/txnforge/actions/workflows/ci.yml)

[简体中文](README.zh-CN.md) · [Architecture](ARCHITECTURE.md) · [Limits](EVIDENCE/known-limitations.md)

Explore transaction isolation with a local MVCC key-value engine. Run the same two transactions under two isolation levels and inspect the commit decisions.

![Transaction console](docs/dashboard-1366x768.png)

## Run locally

Node.js 24 · npm · http://localhost:5199

~~~sh
npm ci
npm run dev
~~~

## Console experiments

Expand **Write Skew Lab**, reverse the commit order and jump to the conflict. Inspect the JSON preview to see why both writes succeed under snapshot isolation. The experiment leaves your console transactions untouched.

1. [Under snapshot isolation, both writers can commit changes to different keys.](docs/write-skew-si.png)
2. [Switch to serializable validation. A read conflict prevents the write skew.](docs/write-skew-serializable.png)
3. [Simulate a crash and inspect snapshot recovery and log replay.](docs/wal-recovery.png)

~~~mermaid
flowchart LR
  Commands --> Transactions --> Validation --> WAL --> Versions
  WAL --> Recovery
  Snapshot --> Recovery
~~~

## Verification

~~~sh
npx playwright install chromium
npm run typecheck
npm test
npm run build
npm run test:e2e
npm run verify:benchmark
~~~

Stop the dev server first. The benchmark contacts the npm audit service, reruns the suites, captures screenshots and verifies a local ZIP. Keep generated logs and packages local.

This local simulator is for experiments. Use synthetic data.


## Provenance and licensing

OpenCode / DeepSeek V4 Pro · Adapted from a deterministic engine benchmark. The original package identifier is retained. No open-source license has been granted for the project code. Dependencies retain their respective licenses.
