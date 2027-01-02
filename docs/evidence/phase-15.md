# Phase 15 · Release and portfolio

Date: 2027-01-01. Base revision `9bbb962`.

## Done

- `Dockerfile`, `compose.yaml`, `.env.example` and a `compose` CI job. The engine gained `AI_HOST`
  (default loopback; any other address needs a service key). Both GitHub workflows passed on `9302740`
  (`Gridium checks` run `53155872971`, `Local contract checks` run `53155873074`).
- CI security job: a reviewed `.secrets.baseline` so only new findings fail; `oracle_bridge.py` switched
  to loopback `http.client.HTTPConnection` (zero Bandit `# nosec` needed).
- Browser check brought up to date with the Phase 8, 11 and 12 pages. Fixed a nested `main` element on
  the ZK Terminal page and restored penalty-event (`SLASH`) display with duplicate-suppression assertion
  in `frontend/scripts/check-ui.mjs`.
- Fixed the intermittent HTTP `422` quote-expiry race in `scripts/e2e-flight-check.ps1`.
- Added [release-manifest.json](../release-manifest.json) with base commit, schema migrations
  (`001_core`, `002_recovery`, `003_security`), `requirements-lab.txt` and npm lockfile SHA-256 digests,
  and rollback target `9302740`.
- Froze Phase 14 `experiments/results/v2` cleanly against commit `8200673` with `enforce_deadline=False`:
  0 fallbacks and 0 mismatches across all 360 episodes on both CPU (`torch 2.16.0+cpu`, `numpy 2.6.0`)
  and NVIDIA RTX 3050 CUDA GPU (`torch 2.5.1+cu121`, `numpy 2.4.6`). `combined` seed `14001` matched
  `617.2256` kWh identically across CPU and two GPU runs.
- About page claims rewritten to match the build. README, dashboard README, [demo](../demo.md),
  [release notes](../release.md) and [case study](../case-study.md).

## Checked locally

Python engine and startup tests, gateway/PostgreSQL tests, frontend type check, lint and build,
`check-ui.mjs`, `check-access.mjs`, `check-terminal.mjs`, secret hook (with reviewed baseline),
Bandit, Ruff, and 360-run CPU + CUDA GPU Phase 14 `v2` replay.

## Rehearsal update

The [72-second walkthrough and transcript](../demo.md#recorded-walkthrough) cover investigation,
a rejected order, reconciliation and closure. The browser drill checks that the redacted export
identifies the same order. The chain receipt demonstration runs separately.

The [rollback job](https://github.com/YashPandit09/GridiumV2/actions/runs/53163090800/job/164628745083)
restored a PostgreSQL dump and the engine journal in a separate Compose project built from
`179b15d`. It compared the duplicated request to the original receipt and verified a single fill.
The [release manifest](../release-manifest.json) links the workflows for the later tested code.
Download the time-limited `compose-images` artifact for measured startup time, image IDs and available
repository digests. Rebuilding a source revision does not guarantee byte-identical images.

## Owner review

- An independent reviewer should reproduce the case, name the rejected order, explain why it was blocked
  and identify the evidence used to release the hold.
- Gridium-owned code uses [Apache 2.0](../../LICENSE). Contributors should confirm their individual claims
  against the [commit history](../case-study.md).
