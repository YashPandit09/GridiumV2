# Phase 14 bounded load test

Script: `frontend/scripts/load-lab.mjs` with `PYTHON` and `CHROME_PATH` set, run from the repository root.
Install the sampler with `python -m pip install -r requirements-load.txt`. Each full run writes a new `reports/load-<timestamp>/load.ndjson`. `--smoke` runs a short version into `reports/smoke`.

The private IPC sample in `queues` includes the total and maximum per-viewer write queue,
`feedAgeMs` since the latest accepted observation, and `processingMs` for the last completed
gateway response. Processing starts when the engine response arrives and includes validation,
recovery and publication when applicable. A duplicate poll can be cheaper than a new tick.
Older archived runs predate these timing fields.

## Setup

- Temporary PostgreSQL, temporary engine journal, random service key and viewer password, online learning off.
- One headless Chromium page holds one authenticated Socket.IO connection per viewer.
- Stages after a 10 s warmup: one viewer for 120 s, five for 300 s, fifteen for 300 s, one for 1,800 s with forced 650 ms disconnects at 14 and 28 minutes. The viewer supplies its last received run and step when reconnecting. The harness fails on a skipped, duplicated or out-of-order step, including across reconnects.
- Stops if available memory falls below 512 MiB. Budget: p95 engine-to-browser receipt below 1,000 ms at 15 viewers.

## What the numbers mean

- Latency is browser receipt time minus the engine tick timestamp, on one host clock.
- Dropped steps are gaps within one connection. Steps missed while reconnecting are counted separately.
- The original v1 archive measures only client write buffers. The new harness also samples the gateway's Engine.IO outgoing packet queues over a private parent process channel every five seconds. Counts exclude kernel buffers and can miss brief spikes.
- During endurance, Chromium renders the last 500 half-hour intervals with Lightweight Charts. Each refresh checks the time axis including empty buckets and all traded closing prices against the PostgreSQL replay.
- Pending intents are trade intents without a stored receipt.
- CPU and resident memory are sampled every 5 s per process family. Shared memory may be counted more than once.

This measures the feed and light text rendering, not fifteen full dashboards or the 3D view.
It says nothing about public capacity.
