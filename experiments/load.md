# Phase 14 bounded load test

Script: `frontend/scripts/load-lab.mjs` with `PYTHON` and `CHROME_PATH` set, run from the repository root.
It writes `experiments/results/v1/load.ndjson` and refuses to overwrite it. `--smoke` runs a short version into `reports/smoke`.

## Setup

- Temporary PostgreSQL, temporary engine journal, random service key and viewer password, online learning off.
- One headless Chromium page holds one authenticated Socket.IO connection per viewer.
- Stages after a 10 s warmup: one viewer for 120 s, five for 300 s, fifteen for 300 s, one for 1,800 s with a reconnect.
- Stops if available memory falls below 512 MiB. Budget: p95 engine-to-browser receipt below 1,000 ms at 15 viewers.

## What the numbers mean

- Latency is browser receipt time minus the engine tick timestamp, on one host clock.
- Dropped steps are gaps within one connection. Steps missed while reconnecting are counted separately.
- Write buffer is the client's outgoing buffer. It is not a server queue depth; server queue depth was not measured.
- Pending intents are trade intents without a stored receipt.
- CPU and resident memory are sampled every 5 s per process family. Shared memory may be counted more than once.

This measures the feed and light text rendering, not fifteen full dashboards or the 3D view.
It says nothing about public capacity.
