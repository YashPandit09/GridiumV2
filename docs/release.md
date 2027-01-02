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

**Verification:** The [Compose job](https://github.com/YashPandit09/GridiumV2/actions/runs/53259720543) starts a fresh lab, validates a household tick and persists a synthetic fill. Its `compose-images` artifact records image IDs, available registry digests and startup time excluding build. The job restores the database dump and journal on a separate build of `179b15d`, then checks the original receipt and the number of fills after duplicate delivery. Schema migrations (`001_core`, `002_recovery`, `003_security`) and lockfile SHA-256 digests are recorded in [release-manifest.json](release-manifest.json).

**Rollback:** To revert from this release to the previous compatible revision (`179b15d`), stop writes, back up PostgreSQL (`pg_dump -Fc`) and the engine journal, verify restoration in isolation per [recovery.md](recovery.md), check out `179b15d` (schema-compatible with `001_core`–`003_security`), rebuild the frontend, and confirm `/health`, `/market-state`, and pending intents before reopening writes.

## Retrieve a rollback build

The [v2.0.0 release](https://github.com/YashPandit09/GridiumV2/releases/tag/v2.0.0)
provides `rollback.tar.gz`, `rollback.sha256` and `rollback-images.txt` as release assets
without the Actions retention timer. These images are the previous compatible build
from `179b15d`, exercised in [run 53260102405](https://github.com/YashPandit09/GridiumV2/actions/runs/53260102405).
Download all three into the same directory and follow the checksum and load steps below.

Successful Compose runs on main retain the two previously tested application images in
`rollback-179b15d` for one day. The companion `compose-images` artifact contains
`rollback-images.txt`, `rollback.sha256`, the release manifest, verification report and video.
Extract both artifacts into one directory, run `sha256sum -c rollback.sha256`, then
`docker image load -i rollback.tar.gz`. Compare the loaded IDs with `rollback-images.txt`.
Use the tags `gridium-rollback-engine:179b15d` and `gridium-rollback-gateway:179b15d`
as image overrides with the matching checkout and `--no-build` in an isolated environment.
The archive excludes mounted volumes, secrets, database dumps and journals.

## Check the release files

From a full Git checkout, run `python scripts/verify_release.py`. It compares the nominated
commit and the current commit to the SHA-256 values in the manifest using Git blobs so that
checkout line endings cannot change the result. The check covers dependency locks, entry
points, migrations, container definitions, license, case and video. The Compose artifact
records both commit IDs in `release-check.txt`.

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

## Source and dependencies

Gridium-owned code uses [Apache 2.0](../LICENSE). See the [license scope](../README.md#license)
for third-party exceptions. Both Python entry points install the same hash-checked CPU lab.
Optional legacy tools in `requirements-extras.txt` are outside the release lock.
