# Phase 14 · Controlled experiments and results

Date: 2027-01-01. Base revision `940e59d` with uncommitted Phase 13 and 14 work. Nothing was committed.
Numbers are in [results.md](../../experiments/results/v1/results.md); the frozen settings are in
[protocol.md](../../experiments/protocol.md) and file digests in [manifest.json](../../experiments/manifest.json).

## Reproduce

Run from the repository root with the project virtual environment. `run.py` refuses to overwrite raw results.
Git must trust the directory, because the model records the source revision.

```
python experiments/run.py
cd blockchain && node node_modules/hardhat/internal/cli/cli.js run scripts/timing.js && cd ..
node frontend/scripts/load-lab.mjs            # needs PYTHON and CHROME_PATH; about 42 minutes
python experiments/report.py
python experiments/plots.py
```

## Findings

- The sandbox DDPG actor did worse than the fixed 134 bps fee in all four environments, by about 8 to 16 kWh
  of unmet energy per day. Its fee stayed near 195 bps, so it behaved almost like a second, higher constant fee.
- The rule-based fee did better than the fixed fee in all four environments.
- Enforcement cut incorrect settlement from 25 Wh to 0 per disputed case. It also held 10 valid trades
  (the battery sensor fault) and raised escrow.

## Limits

- Synthetic data, one training seed, local host. Results do not show how a different training budget would do.
- Security fixtures are deterministic. Their zero-width interval says nothing about field variation.
- Security admission is offline: signed fixtures through `backend/security/response.js`, not the live gateway
  or database.
- Load used light browser viewers, not full dashboards. Server queue depth was not measured.
- Chain timing uses an in-process chain. The first verification includes curve start-up.

## Deviations and fixes

- One peak-environment seed (14009) was excluded from matched estimates because the actor fell back.
- Every environment exceeded the 1 kWh/day interval width, so all were extended once to 30 seeds.
- The first load run compared fills in the wrong order and reported 7 inconsistent fills in the endurance
  stage. The order was corrected and warmup plus endurance were repeated into `load-recheck.ndjson`.
  The original log is kept.
- `scripts/e2e-flight-check.ps1` still matched the old proof message, so the startup test failed at `940e59d`'s
  wording. It now also accepts "Proof verifier disabled". `-RequireProof` still fails.
