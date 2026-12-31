# Phase 1 · Verification and handoff

## Reproduce from a fresh checkout

Use the [install instructions](../README.md) with the two npm locks and requirements-lab.txt. Stop any Gridium launcher first. Use a clean checkout without model weights or circuit artifacts. Reserve the development ports and ports 18080/18081 for the static test. If the default gateway is busy, export PORT=18000. Do not use a production or shared service for flight checks.

Run from the root with the lab environment active. The build must precede the startup tests. `npm test` combines the last three test commands.

```sh
python -m pip check
npm audit --prefix backend --audit-level=high
npm audit --prefix frontend --audit-level=high
node --check backend/index.js
node frontend/scripts/check-gateway.mjs
cd frontend
node node_modules/typescript/bin/tsc --noEmit --incremental false -p tsconfig.app.json
node node_modules/typescript/bin/tsc --noEmit --incremental false -p tsconfig.node.json
npm run lint -- --max-warnings=0
npm run build
cd ..
python -m pytest -qs ai-engine/tests
node --test backend/test/gateway.test.cjs
python -m pytest -qs tests
```

In a separate Python 3.12 environment, install the check tools and run the following. Stage intended content before scanning, review the staged diff and verify that there are no unstaged tracked differences. The scanner reads tracked working files. A finding requires review before publishing. CI checks the committed tree and never publishes the scanner output.

```sh
python -m pip install -r requirements-checks.txt
git diff --cached --stat
git diff --exit-code
detect-secrets scan --no-verify
ruff check --select E9,F63,F7,F82 app.py ai-engine tests
bandit -r -lll -q app.py ai-engine tests
pip-audit --disable-pip --no-deps -r requirements-lab.txt
```

The scanner's results object must be empty. The Ruff selection detects syntax and selected runtime errors. Bandit gates high-severity findings. The Python audit checks the enumerated Windows lab dependency versions, using the public torch version for its CPU build. It does not resolve arbitrary extras, enforce wheel hashes or audit the inherited broad requirements files. Run pip check after installing. Repo actions are pinned to full upstream commits with read-only contents access. No deployment keys or write tokens enter the test jobs. Engine, gateway and startup JUnit reports expire after seven days. See [GitHub secure use](https://docs.github.com/en/actions/reference/security/secure-use) and [NIST SSDF](https://csrc.nist.gov/projects/ssdf).

## Results and interpretation

See the [redacted transcript](evidence/phase-1.md) for the tested revision, runs, service addresses and exit behavior. Passing characterization tests mean the observations below reproduced. Replace each assertion with the intended behavior when its owning phase ships.

|Check|Phase 1 result|
|---|---|
|App and Node TypeScript projects|Both pass independently with no emit. Production build succeeds with a large bundle advisory.|
|Frontend lint|Original five errors and one warning cleared. Zero warnings allowed.|
|Gateway|Node syntax, ESLint and one gateway test pass. Health is independent of upstream availability.|
|Python|Four engine tests pass including five increasing WebSocket steps, command responses, legacy shape mismatch and 480 paired steps.|
|Startup|Seven tests cover occupied port survival, invalid configuration, partial spawn cleanup, absent services, connected stream and engine loss, second launch and static mode.|
|Security|No tracked secret findings, selected Ruff or high-severity Bandit failures. Both active npm locks and pinned lab audit report zero known vulnerabilities at review time.|
|Optional proving|Skipped on the explicit missing-artifacts response. Strict mode returns exit 1. No verification claim.|

Original lint locations relative to frontend/src were components/ui/BootSplash.tsx:49 and MobileGuard.tsx:15 (effect state), GlowButton.tsx:81 (suppressed type check), pages/NodePage.tsx:351 (extra memo dependency) and :353 (two random calls in render). The small fixes use a store subscription, lazy media state, a CSS variable spread and a stable demo identifier. No rules were disabled.

## Known limitations and ownership

The maintainer owns each entry through the subsystem shown. The navbar marks the lab experimental. Keep all market and proof output illustrative, use no real funds and do not publish this build as a secure application.

|ID|Observed behavior or risk|Owner and planned action|
|---|---|---|
|P1-01|REST /nodes has 15 entries while /tick and /ws have empty node arrays. Aggregate state and UI fallbacks cannot establish live household telemetry.|Engine and UI, P2. Test a consistent snapshot and mark sources.|
|P1-02|POST /chaos accepts cloud_cover with status and event. /chaos/reset returns 400 because the variable route handles reset. The gateway may emit events despite a failed command.|API, P2. Correct route priority and acknowledgements.|
|P1-03|Engine POST /swap is absent (404). The gateway maps failed trades to 503. Random event labels can look like transactions.|Gateway, P2. Explain unavailability. Market, P4. Implement and test actual simulation execution.|
|P1-04|Legacy training produces three features. The actor expects seven and rejects this shape. Its action is scalar. No training success is claimed.|ML, P5. Align observation and action contracts.|
|P1-05|No measured response to the fee outside the fee field in the paired experiment.|Market, P4. Add responsive demand and settlement before policy evaluation in P5.|
|P1-06|Clock, battery units and reproducibility need physical validation. No real dataset or training run is part of this release.|Simulation, P3. Validate energy balance and repeatable input.|
|P1-07|Unauthenticated routes, cross-origin access, local mock events and a development verifier preclude trusted operation.|Access P7, chain P10 and proofs P11. Keep local and synthetic. See the [risk register](threat-model.md).|
|P1-08|FastAPI startup event and test client compatibility warnings, plus a large Vite chunk.|Engine P2 and UI P15. Migrate lifecycle and test client, profile bundle.|
|P1-09|Inherited Hardhat lock reports 19 low, 15 moderate, 20 high and 1 critical (handlebars).|Chain maintainer. Quarantine until reviewed. No install, CI execution, deploy or wallet use. Review by 2027-01-30 or before any chain work, whichever comes first. No approval to enable it by expiry.|

### Dependency review

The [manifest](baseline.md) records the pre-change counts. npm registry updates stayed within the existing direct dependency ranges. Overrides pin qs 6.16.1 and jsonpath's underscore 1.13.8 in the gateway, and ws 8.23.4 in the frontend. Recheck when refreshing locks. The CPU wheel came from download.pytorch.org, and other lab requirements were resolved with pip against PyPI and the CPU wheel's dependencies. The first audit flagged setuptools 78.1.0. Upgrading to 84.1.0 cleared the findings and pip check passed. The separate blockchain lock is excluded from both active installs. A clear audit is a point-in-time check.

### Fee comparison

Seed NumPy and reset AegisEnv for seeds 0–9, run 48 steps per seed at each fixed fee (0.001 versus 0.05), inject cloud cover at zero-based step 18 and peak demand at 31, and compare matching rows. Across 480 pairs the maximum absolute difference was zero for all seven observation components, reward, imbalance, price and both reserves. The reported fee differed by 0.049. Price remained 0.0842 with reserves 5000 and 421. This bounds the conclusion to the tested scenarios.

## Recovery and next decision

Use the individual startup commands in the README for diagnostics. To compare against the original source safely, create a separate worktree with `git worktree add --detach ../Gridium-baseline a3a0f66`. Inspect it offline. The legacy launcher may clear unrelated ports. For a working Phase 1 rollback use the tested revision in the transcript. Re-run the smoke test and check the original listener before and after. No shared history rewrite is needed.

The first deferred issue is P1-01. A new decision to begin Phase 2 is required before changing telemetry or command behavior. Training, contracts, proving, market features and public hosting remain outside Phase 1.
