# Phase 8 detections

The protected gateway uses [soc-1](../backend/security/rules.js). These thresholds are synthetic lab assumptions. No score measures intent or grid health.

| Rule | Input and expected value | Severity |
| --- | --- | --- |
| Capacity | Signed generation from 0 through 6 kW, using the plan's uniform fixture | High |
| Stale | Signed reading at most 20 seconds old at ingestion | Medium |
| Volume | At most 20,000 Wh bought and sold per run and node in 60 seconds of database time | Medium |
| Reserves | Previous tick or fill in journal order plus signed changes from the fill, in Wh and micro-USDC | High |

The identity gate rejects readings older than 30 seconds. Only authenticated, accepted events enter correlation. Stale warnings cover the interval above 20 through 30 seconds. Silence alone creates no event. The first pool observation provides a baseline when no earlier snapshot exists. Replaying a burst of historical orders can produce volume alerts.

Reading evidence uses the signed payload hash and the device binding. Market evidence uses the swap event and node. A case groups one run, node and meter (or the market stream) within 15 minutes of the last observation. Contained cases continue collecting past the window. A clean follow-up adds evidence to an existing case. Duplicate ingestion exits before collection. All changes commit with the source transaction.

Set SOC_RECOMMENDATIONS=0 on the gateway and restart to hide advisory prompts during rule review. Data collection and existing holds continue. Only the operator can approve a hold. See the [playbook](incident-playbook.md).
