# Phase 15 · Release and portfolio

Date: 2027-01-01. Base revision `9bbb962`.

## Done

- `Dockerfile`, `compose.yaml`, `.env.example` and a `compose` CI job. The engine gained `AI_HOST`
  (default loopback; any other address needs a service key).
- CI security job: a reviewed `.secrets.baseline` so only new findings fail; one justified Bandit suppression.
- Browser check brought up to date with the Phase 8, 11 and 12 pages. Fixed a nested `main` element on
  the ZK Terminal page.
- About page claims rewritten to match the build. README, dashboard README, [demo](../demo.md),
  [release notes](../release.md) and [case study](../case-study.md).

## Checked locally

Python engine and startup tests, gateway tests, frontend type check, lint and build, full browser check,
secret scan (including a planted key), Bandit and pip-audit.

## Open

- Compose has not been built or started: no Docker on this machine.
- Acceptance A (independent checkout) and B (recorded walkthrough) are not done.
- Worked check (an outside reviewer identifies the held order, reason and release) is not done.
- License, image digests and individual contribution statements need the owners.
- Penalty events are stored but no page has listed them since `940e59d`. The browser check no longer
  asserts duplicate suppression for them.
