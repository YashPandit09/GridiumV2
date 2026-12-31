# Phase 1 baseline manifest

The new main branch begins with a source snapshot of the [Live-Ai project](https://github.com/YashPandit09/Live-Ai) by Shaunak Rane, Yash Pandit and Sanket Deka. The snapshot preserves all 81 tracked paths from local backend-ai at 3234871315b079a8dd2a228eb462a4780e26ce40, including the working README.md and .gitignore edits. The branch was eight commits ahead of its tracking branch. See [ADR 001](decisions/001-baseline.md). No original history was rewritten.

## Preserved outside this repository

The source checkout remains in place. A separate local backup captured tracked and untracked non-ignored files before implementation, excluding the temporary Word lock file. Do not publish these as application dependencies.

- Gridium Implementation Plan.docx and Gridium Master Implementation Plan v2.0.docx (the latter governs the work)
- a.py (unrelated exercise), generate_graph.py and generate_graph2.py through generate_graph5.py
- amm_invariant_stability.png, grid_stability_imbalance.png, price_volatility_fee_response.png, training_convergence.png and zk_proof_performance.png (illustrations, excluded from evidence)
- Ignored dataset, installed packages, caches and local artifacts remain solely in the original checkout. Never import private keys, environment files or model artifacts from a working directory into a release.

## Original environment

Windows, Git 2.48.1.windows.1, Node 22.14.0, npm 11.3.0 and Python 3.12.5. The original environment had torch 2.5.1+cu121, numpy 2.4.6, gymnasium 1.2.3, fastapi 0.115.0, uvicorn 0.30.6, pandas 2.3.3, httpx 0.28.1, pytest 9.0.2, websockets 15.0.1 and pydantic 2.14.3. This describes the developer machine only.

The npm registry locks are backend/package-lock.json, frontend/package-lock.json and blockchain/package-lock.json. The root package has no dependencies or lock. Root and engine requirements files contain overlapping Python ranges with no lock. Snapshot lock blobs can be recovered with `git ls-tree -r $(git rev-list --max-parents=0 HEAD)`. Do not run the original auto-installing, port-clearing launcher to compare versions.

## Initial review

No CI in the imported tree. Preserve the two TypeScript targets, inventory lint debt, add Python and gateway static checks, require stream progress, exercise startup failures, retain redacted results, and keep optional proving separate. Initial npm audit totals (low/moderate/high/critical) were gateway 0/3/11/1, frontend 2/6/16/2 and blockchain 19/15/20/1. The chain toolchain remains isolated and outside Phase 1. Review the [risk register](threat-model.md) before widening access.
