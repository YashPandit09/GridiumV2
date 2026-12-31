# Phase 1 · Baseline and safe startup

**Acceptance record, 31 December 2026.** GridiumV2 main, initial snapshot a3a0f66, implementation c28ebfdaec97124fa60f756ab51823d954f00feb. [GitHub Actions run 52916925412](https://github.com/YashPandit09/GridiumV2/actions/runs/52916925412) passed engine, frontend, gateway, security and startup on Linux. Gateway, engine and startup artifacts were present. The clean Windows rehearsal cloned that same remote revision, installed both locked npm projects and used a dedicated Python 3.12.5 environment with CPU PyTorch, without inherited packages, weights, a dataset or proving artifacts.

## Work completed

- a3a0f66 preserved 81 application paths and added the source manifest, ADR and STRIDE register. All 94 original backed-up files matched their local backup by SHA-256 after implementation. The original branch remained at 3234871 with its prior edits.
- 0777971 replaced destructive port clearing and implicit installation, standardized startup, connected configured URLs and updated the two active npm locks.
- 698ee9f added regression and process tests, revised the flight script, pinned lab versions and cleared inherited static findings.
- c28ebfd added separate CI jobs, scanner pins and limited report retention. The subsequent handoff adds the root test shortcut and documentation.

## Selected Windows output

Run identifier Windows-c28ebfd. The existing port 8000 listener remained live. PORT was set to 18000 for dev runs. Ephemeral addresses, local paths, process identifiers and connection IDs are omitted. See [reproduction commands](../checks.md).

```text
No broken requirements found.
backend     found 0 vulnerabilities
frontend    found 0 vulnerabilities
ok 1 - gateway liveness is independent of engine availability
All checks passed!
No known vulnerabilities found
5 advancing WebSocket frames, REST nodes=15, stream nodes=0 (P1-01)
480 paired steps, maximum absolute differences:
[0. 0. 0. 0. 0. 0. 0. 0. 0. 0. 0. 0. 0.049]
4 passed, 3 warnings in 7.58s

READY engine http://127.0.0.1:8001
READY gateway http://127.0.0.1:18000
READY vite http://127.0.0.1:5173
PASS advancing Socket.IO stream
KNOWN P1-01 - empty tick telemetry
PASS=5 FAIL=0 SKIP=1
STOPPED vite
STOPPED gateway
STOPPED engine

READY engine http://127.0.0.1:8001
READY gateway http://127.0.0.1:18000
READY vite http://127.0.0.1:5173
STOPPED vite
STOPPED gateway
STOPPED engine

READY engine http://127.0.0.1:18081
READY gateway http://127.0.0.1:18080
READY static UI http://127.0.0.1:18080
STOPPED gateway
STOPPED engine
7 passed in 41.83s
## main...origin/main
ALL REQUIRED CHECKS PASSED
```

## Negative controls

|Scenario|Expected result|Observed|
|---|---|---|
|Disposable listener owns gateway port|Refuse launch, preserve listener|Nonzero exit and successful byte exchange with original listener|
|Second child cannot spawn|Clean up first child|Termination and wait asserted with simulated failure|
|Neither service available|Required probes fail|0 pass, 6 fail, 0 skip, exit 1|
|Only engine lost during live run|Gateway health stays up, readiness fails, supervisor stops siblings|1 pass, 4 fail, 1 skip, exit 1|
|Proof required with missing artifacts|No optional exemption|5 pass, 1 fail, 0 skip, exit 1|
|Normal clean lab|Missing circuit files alone are optional|5 pass, 0 fail, 1 skip, exit 0|

Both TypeScript projects, strict lint, static build, JS analysis, selected Python checks and tracked content scan passed. Phase 1 acceptance covers baseline behavior and safe local startup. It does not certify economic correctness, proof soundness, policy effectiveness or public deployment safety. The issue register and rollback instructions are in [checks](../checks.md). Work stops here.
