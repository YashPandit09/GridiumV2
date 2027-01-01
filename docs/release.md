# Release notes and rehearsal

## Run with Docker Compose

```sh
cp .env.example .env      # fill both values
docker compose up --build --wait
```

Open http://127.0.0.1:8000. Only the gateway is published, on host loopback. The engine and database
sit on internal networks. `docker compose down` keeps data; add `--volumes` to erase it.

This profile runs the open local dashboard with PostgreSQL storage. It does not enable sign-in, the chain
drill or proving; run those from a source checkout. The gateway keeps its rule that a non-loopback address
needs sign-in and HTTPS, and a forwarder shares its network namespace instead.

**Verification:** The [Compose job](https://github.com/YashPandit09/GridiumV2/actions/runs/53163709668) starts a fresh lab, validates a household tick and persists a synthetic fill. Its `compose-images` artifact records image IDs, available registry digests and startup time excluding build. The job restores the database dump and journal on a separate build of `179b15d`, then checks the original receipt and the number of fills after duplicate delivery. Schema migrations (`001_core`, `002_recovery`, `003_security`) and lockfile SHA-256 digests are recorded in [release-manifest.json](release-manifest.json).

**Rollback:** To revert from this release to the previous compatible revision (`179b15d`), stop writes, back up PostgreSQL (`pg_dump -Fc`) and the engine journal, verify restoration in isolation per [recovery.md](recovery.md), check out `179b15d` (schema-compatible with `001_core`–`003_security`), rebuild the frontend, and confirm `/health`, `/market-state`, and pending intents before reopening writes.

## Before presenting a build

1. Record the commit, `requirements-lab.txt` and npm lockfiles, and image digests (`docker compose images`).
2. Confirm both GitHub workflows pass for that commit.
3. Run the [sample incident](demo.md).
4. Stop the engine, confirm the dashboard marks the feed stale, restart it and check nothing was posted twice.
   [Recovery guide](recovery.md).
5. Check every public statement against a file in `docs/evidence` or `experiments/results`.

## Not included

- Hosted deployment, public capacity testing or a professional security audit.
- Image digest pinning. Tags are pinned by version only.
- Tracing or metrics dashboards. No measured question has needed them yet.
- A license file. The owners have not chosen one, so do not redistribute.
- `requirements.txt` and `ai-engine/requirements.txt` remain unpinned. Use `requirements-lab.txt`.
