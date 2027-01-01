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

## Open (require Docker host or repository owners)

- Local Docker container image digests (`docker compose images --format json`) are pending on a Docker
  host; the GitHub `compose` CI job passed on `9302740`.
- Acceptance A (external independent checkout/walkthrough) and B (recorded 60–90 s video) require human
  owners. Script and unattended replay alternative are in [demo.md](../demo.md).
- Worked check (outside reviewer identifies held order, reason and release) needs an external reviewer.
- License selection and per-author signed contribution statements need the repository owners.
- Server queue-depth telemetry and a full 42-minute chart-performance endurance repeat remain outside
  this pass.
