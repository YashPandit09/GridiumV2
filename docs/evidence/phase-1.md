# Phase 1 · Baseline and safe startup

## Worksheet D · Phase handoff

|Field|Completed record|
|---|---|
|Objective|Phase 1. Preserve the source, establish repeatable local startup and shutdown, and make baseline failures visible.|
|Branch and starting point|GridiumV2 `main` from snapshot `a3a0f66`. The original handoff was [e7ec0c5](https://github.com/YashPandit09/GridiumV2/commit/e7ec0c51a5cba676cc9075f3051272de3c855040) with [passing run 52917300863](https://github.com/YashPandit09/GridiumV2/actions/runs/52917300863).|
|Prerequisites|Python 3.12, Node 22.14, npm, CPU wheels, both npm locks and PowerShell. No private inputs. See [setup](../../README.md).|
|Task 1 · Preserve|[Manifest](../baseline.md), [ADR](../decisions/001-baseline.md), [boundary diagrams and risks](../threat-model.md) and the verification script. The 81 imported files matched the initial snapshot. External comparison is described below.|
|Task 2 · Launch|app.py, engine entry points and backend/index.js. Repeated development startup, static mode and occupied-port refusal passed. A dedicated Axios client keeps loopback traffic direct. Both local and remote proxy cases passed.|
|Task 3 · Verify|Run `npm test` after the static build. Five engine, two gateway and seven startup tests passed. [Static checks and scanner commands](../checks.md) include both TypeScript projects, lint, dependency audits and the secret scan.|
|Evidence and run ID|Runtime revision [96d218c](https://github.com/YashPandit09/GridiumV2/commit/96d218c26a38ac4a64addb763e63092fdb2004b3) and [run 52928139921](https://github.com/YashPandit09/GridiumV2/actions/runs/52928139921). The [main branch run list](https://github.com/YashPandit09/GridiumV2/actions/workflows/ci.yml?query=branch%3Amain) also covers subsequent documentation commits. Match the run SHA to `git rev-parse HEAD` when reviewing a checkout.|
|Regression and skips|The negative controls below returned the expected errors. Proof generation alone skipped because its artifacts are absent. Strict mode failed as expected. See [P1-01 through P1-09](../checks.md#known-limitations-and-ownership).|
|Recovery|Use a detached worktree at `96d218c` for the tested runtime. To compare with the earlier handoff, use `e7ec0c5` with the original proxy limitation. Repeat `python app.py --smoke-test` and verify the unrelated listener still responds.|
|Excluded scope|Phases 2–15, including telemetry repairs, market changes, training, chain tooling, proving and deployment.|
|First unresolved item|P1-01. Coordinate the node snapshot in Phase 2 after authorization. No Phase 2 changes are included.|

Decision: Ready to advance

This decision closes Phase 1 only. All five Linux jobs passed on the runtime revision. The fresh Windows checkout repeated all 14 tests successfully. No work on Phase 2 has started.

For the latest cross-phase regression results see the [Phase 1–3 recheck](review-2-3.md#recheck-across-phases-13). The counts below describe the original Phase 1 checkpoint.

## Recheck on Windows · 31 December 2026

The main checkout passed 14 tests with development PORT=18000. The original port 8000 listener remained present. The automatic Windows fallback also passed both flight tests with PowerShell 7 absent from the process PATH, HTTP and HTTPS proxies set, and NO_PROXY unset. Windows PowerShell 5.1 ran strict lint without a forwarding warning. The earlier PowerShell 7 executable came from the Codex runtime.

The gateway regression fixture originally returned the proxy's response instead of the local engine's response. After the fix the local engine received the GET and POST calls, and the remote test hostname still used the local proxy fixture. No external engine was contacted.

### Dependency and documentation checks

A fresh Windows environment installed the locked CPU lab with `--require-hashes`. A separate dry run with an intentionally incorrect SHA-256 digest rejected the wheel. The strict advisory scan covered 44 public version pins including the base PyTorch release. The active frontend and backend locks had zero npm audit findings. The quarantined chain lock remains P1-09. Both diagrams in the threat model parsed with Mermaid 11.

### What another reviewer can verify

From a full clone, run `python scripts/verify_baseline.py`. This checks the 81 imported paths at the root commit and their combined SHA-256 digest. For each sorted path, the script hashes the UTF-8 path, a zero byte and the binary SHA-256 digest of its contents into the aggregate.

The optional `python scripts/verify_baseline.py --source ORIGINAL --backup BACKUP` check requires the separate source checkout and backup directory. It matched source HEAD `3234871315b079a8dd2a228eb462a4780e26ce40`, the 94 original and backup files, the recorded aggregate and the 81 imported file contents. Without both external directories this comparison is explicitly skipped. The public repository alone cannot establish the prior state of a private worktree.

## Work completed

- a3a0f66 preserved 81 application paths and added the source manifest, ADR and STRIDE register. All 94 original backed-up files matched their local backup by SHA-256 after implementation. The original branch remained at 3234871 with its prior edits.
- 0777971 replaced destructive port clearing and implicit installation, standardized startup, connected configured URLs and updated the two active npm locks.
- 698ee9f added regression and process tests, revised the flight script, pinned lab versions and cleared inherited static findings.
- c28ebfd added separate CI jobs, scanner pins and limited report retention. The subsequent handoff adds the root test shortcut and documentation.

## Historical Windows output · initial rehearsal

Run identifier Windows-c28ebfd, paired with [run 52916925412](https://github.com/YashPandit09/GridiumV2/actions/runs/52916925412). The counts in this excerpt predate the additional weight and proxy tests. The existing port 8000 listener remained live. PORT was set to 18000 for dev runs. Ephemeral addresses, local paths, process identifiers and connection IDs are omitted. See [reproduction commands](../checks.md).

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
