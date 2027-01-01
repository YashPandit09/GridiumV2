# Phase 8 handoff

Started from main at f6dc5dc. The [Phase 7 evidence](phase-7.md) and STRIDE risk R01 informed the protected simulation drill. The objective was to follow one suspicious reading through financial disposition and recovery.

## Recorded results

- **Detection.** [Rules](../../backend/security/rules.js), the signed reading handler and fill writer collect evidence in the source transaction. [Case tests](../../backend/tests/cases.test.js) covered all four rules. In run `calibration`, a signed 28 kW observation against the 6 kW fixture and two repeated deliveries produced one case. A separate stale observation closed as a false alarm.
- **Investigation.** [SecurityPage](../../frontend/src/pages/SecurityPage.tsx) and [IncidentPage](../../frontend/src/pages/IncidentPage.tsx) replace the analyst placeholder. The [screenshot](soc.png) shows a separate disposable browser run with synthetic restricted data. The browser exercised all six roles, signed ingestion, investigation, containment, fresh follow-up, release, sensor fault closure and auditor download.
- **Recovery.** [Case service](../../backend/security/cases.js), [migration](../../backend/db/003_security.sql), access policy and gateway journal retain one rejected command and its outcome (`status`, `reason`, `commandId`, `runId`, `nodeId`) across retry and `/swap/:commandId` lookup before and after release. Release failed before a fresh observation, with an unresolved intent, and after a new alert arrived during containment. A new alert during recovery attached to the same case, blocked closure, and allowed operator re-hold. An outdated pre-hold backup synced cleanly against the engine journal while missing the subsequent hold and rejected trade, confirming why manual verification against an independent record remains mandatory. A post-hold backup retained both the active hold and rejected receipt. Archived redacted exports reconstructed from `case_access` after `pg_dump`/`pg_restore` matched their original SHA-256 digest (after normalizing JS `Date` objects in `evidence.js`). Case routes validate UUIDs (`400`), restrict `review` fields to analysts and operators, and return `403` for unauthorized roles (`prosumer`, `admin`, `lab_runner`, and cross-role actions). Two analysts saw the same timeline. The [redacted report](case.json) preserves both denials, the correction, recovery checks and the blocked order. A separate analyst release request returned 403 and was logged in restricted identity history.

## Reproduction

Use the repository's Python 3.12 lab environment, Node 24, PostgreSQL 17 utilities and Chromium. Run from the project root. The successful integrated checks used a disposable local copy with dependencies from the lockfiles, Phase 5 evidence and access to the starting Git revision. The checkout volume required a process-scoped Git safe.directory exception for provenance tests. No global Git setting changed.

| Command | Result |
| --- | --- |
| node --test backend/test/gateway.test.cjs backend/tests/*.test.js | 27 passed including PostgreSQL restore |
| npm run build --prefix frontend | Passed with Vite chunk size warning |
| npm run lint --prefix frontend | Passed |
| node frontend/scripts/check-access.mjs | Passed in Chromium |
| python -m pytest -q ai-engine/tests | 109 passed with one Starlette deprecation warning |

Set SAVE_CASE=1 for the case test to regenerate the example JSON. Set SOC_SCREENSHOT to an output path for the browser capture. IDs, times and digests vary. PostgreSQL 17.12 Windows binaries matched the [vendor checksum](https://get.enterprisedb.com/postgresql/postgresql-17.12-1-windows-x64-binaries.zip.sha256), which differed from the historical Phase 6 note.

## Scope and rollback

This is a single protected lab with a shared analyst queue. Thresholds need calibration before use with other fixtures. The hold applies to new manual gateway orders for a run and node. It does not stop physical dispatch or reverse a fill. The UI displays a snapshot and needs refresh. Full case history is loaded at once. Independent proof, automatic intervention, load testing and external transfers remain outside this drill.

To roll back, pause trading and preserve a full database backup and engine journal. Reconcile active holds before reverting the application to f6dc5dc. Earlier code cannot enforce these holds. Keep trading disabled until restrictions are resolved or the Phase 8 gateway is restored. Preserve the additive tables and test restoration in isolation.

Phase 8 acceptance checks passed for this lab. Phase 9 has not started.
