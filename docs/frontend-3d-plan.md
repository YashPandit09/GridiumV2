# Frontend and 3D demonstration plan

**Goal.** In 90 seconds a reviewer should be able to explain where electricity was
generated, what was traded, why one sale failed and what allowed trading to resume.

## v2.1 preview

Run the [local demo](../README.md) and open [the replay](http://127.0.0.1:18200/tour).
The home page also offers visitor access. Only the live workspace can submit a
synthetic sale. The visitor sees household 14 and neutral buildings for other lots.
The market terminal below the scene lists receipts. It uses simulated balances.
The diamond is an accounting pool. The solid arrows show net power at each home,
without modeling a physical path between homes.

The replay uses [a single recorded drill](../frontend/src/tour.json). It has a
different order ID from the earlier walkthrough. Seek to 44 seconds for the
rejection, 52 for the denied release and 59 for the follow-up. The final screen
reports a separate experiment. The original dashboard and role-specific case
review remain accessible. Select **Sign in** for the role login.

### Validation on 2 January 2027

A Lenovo 83GS with an RTX 3050 Laptop GPU ran Chrome 159.0.8154.113 using
ANGLE Direct3D 11 at 1280 × 720. The full 1× replay had 4,373 intervals between
WebGL clears over 90.54 seconds, averaging 48.3 draws/s with a 21.4 ms p95.
Peak sampled JavaScript heap was 13.6 MiB. These measurements track scene
submissions and JS memory only. They exclude GPU memory and display latency.

To repeat, build the frontend, start the demo and open the tour. In a Chromium
performance trace, count scene draws between play and the end at 1:30. For the
above run a Playwright probe timestamped WebGL2 clear calls with performance.now()
and sampled performance.memory.usedJSHeapSize with precise memory enabled.
The browser suite also checks all seven stops, no replay writes, keyboard seeking
and 15 list entries with WebGL disabled at 390 × 844. Run
`node frontend/scripts/check-ui.mjs` and `node frontend/scripts/check-access.mjs`
after building. An independent usability review is still open.


## Screen layout

Use a warm daylight neighborhood with 15 low-poly homes, rooftop panels, visible
batteries and a central market marker. Keep camera north and house positions stable
throughout the incident. Use the same house numbers in the 3D scene, terminal and case list.

| Area | Content | Primary interaction |
|---|---|---|
| Header | Live or recorded, run, step, feed age, active fee and unit | Switch source with an explicit confirmation when an order is pending |
| Scene | Homes, battery gauges, solar output, grid import and export | Select a home or focus a confirmed trade |
| Detail panel | Selected home's generation, load, state of charge, eligibility and last decision | Inspect the reading, quote or receipt |
| Timeline | Tick marks, sale, alert, hold, rejection, evidence and release | Pause, seek, change speed or jump to a decision |
| Footer | Physical and market legends, keyboard help, data limitations | Switch to list view or reduced motion |

### Two entry points

- **Try the live demo** opens the real protected visitor session for household 14.
  A visitor can submit the existing 100 Wh sale and inspect its result. Show other homes
  as neutral silhouettes when the role lacks their readings. Keep administrator controls
  behind their existing login. Never send a browser the unfiltered operator feed.
- **Watch the incident** opens a curated synthetic replay for household 0. Use the
  [recorded case](evidence/case.json) and [walkthrough](demo.md#recorded-walkthrough)
  as references. Create a sanitized fixture with synchronized physical ticks, decisions
  and receipts from a single new seeded drill. Do not stitch unrelated live runs together.
  The timeline must work offline and must never post a command.

## Guided 90-second story

| Time | Camera and visible evidence | What the viewer learns |
|---|---|---|
| 0–12 s | Overhead view, sun angle from simulated time, selected roof and battery | kW measures power. Battery charge is a percentage. One simulated interval lasts 30 minutes. |
| 12–25 s | Follow a confirmed sale from a household to the market marker. Open its receipt and highlight the wallet deltas. | The energy quantity, credit received and fee come from a fill. A quote alone moves nothing. |
| 25–38 s | Focus household 0. Pin the 28 kW reported reading beside the 6 kW rating. Mark the report disputed. | An implausible reading needs review. It does not establish malicious intent. |
| 38–52 s | Put a lock on the market route for household 0. Show the 100 Wh order ID and rejection reason. Keep the physical layer and other homes running. | A settlement hold leaves physical service running. No fill, wallet change or trade animation occurs. |
| 52–66 s | Pause on the denied release. Reveal the new signed 4 kW reading and reconciliation result in order. | A fresh reading alone cannot lift the hold. The operator must verify recovery. |
| 66–78 s | Show approval, then closure as a sensor fault. Reopen the route and leave the rejected order in history. | A later sale requires a new order. A release cannot retroactively fill a rejection. |
| 78–90 s | Pull back and show a clearly separate [paired experiment](../experiments/results/v2/results.md) with sample size and uncertainty. | Explain the trade-off between incorrect settlements and valid trades held. Identify the weaker learned fee result. |

## Scene rules

1. Show physical flows with solid arrows and kW labels. Show confirmed market activity
   with a dashed arc, Wh amount and receipt ID. The market marker represents accounting.
   Do not imply that electrons were routed through a liquidity pool.
2. Derive roof brightness from accepted generation and gauge height from battery charge.
   Clamp visual ranges while keeping raw values visible to authorized reviewers.
   Never use a disputed reading to animate real generation. Pair color with shape and text.
3. Use one event clock keyed by run, sequence and step. Deduplicate fills by delivery ID.
   Interpolate motion between adjacent valid frames only. Freeze on stale data, mark gaps
   and disable writes. A seek rebuilds state up to that point without firing side effects.
4. Only display a delivery route after matching a stored fill to the active run and
   permitted household. A URL parameter alone cannot establish a trade. Separate local
   chain receipts from simulator receipts and label unavailable chain features explicitly.

## Implementation order

| Milestone | Changes | Acceptance |
|---|---|---|
| 1. Evidence | Extend the disposable browser drill to capture a redacted, versioned replay fixture and expected state at each stop. | Reject private fields, invalid ordering and mixed runs. Reconcile physical totals and all wallet deltas. |
| 2. State | Add a pure projection shared by `ReplayPage`, `AccessGate` and `MicrogridCanvas`. Bind the view to role and run. | Seeking backward and forward yields identical balances. Switching sources clears stale overlays. |
| 3. Scene | Extend `ProsumerNode`, `AMMCore` and `ParticleFlow`. Replace decorative transaction motion with verified event cues. | One animation per confirmed delivery. Rejected and duplicate events produce none. |
| 4. Guided UI | Add camera bookmarks, captions, timeline controls, decision cards and receipt links. Use the same projection for mobile and list views. | Keyboard-only operation, reduced motion, readable 390 px layout and a WebGL-free fallback all pass. |
| 5. Validation | Compare screenshots and text at all seven stops. Run the full browser, role, reconnect, bundle and load suites. | No unexpected writes or unauthorized data. Keep the existing 500 kB per-chunk budget. Record frame time and memory on named devices. |

Use instanced geometry and shared materials. Load the scene only on demand. Target 30 fps
at 1280 × 720 on the reference laptop and capture p95 frame time over the full tour.
If it exceeds 33 ms, lower particle density, shadows and pixel ratio before changing the
telemetry rate. Publish the measured result, including the fallback path.

**Release review.** Ask an independent reviewer to name the disputed household, rejected
order, reason, fresh evidence and approving role using only the interface. Record where
they hesitate. Fix unclear labels, repeat the review and capture a captioned walkthrough.
