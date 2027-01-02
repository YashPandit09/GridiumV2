# Demonstration guide

All data is synthetic. Use disposable accounts only.

## Interactive desktop demo

Activate the Python lab, install the frontend and backend dependencies and make the PostgreSQL
tools available as described in the [setup guide](../README.md#setup-clean-checkout).

```sh
npm run build --prefix frontend
node scripts/demo.mjs
```

Open http://127.0.0.1:18200. Choose **Try the live demo** to enter shared household 14.
Watch the step number advance, sell 100 Wh and inspect the fill ID and market history.
Use **Check original order** after an uncertain write. A confirmed fill updates synthetic
balances. All visitors share this account, including its inventory and history. The gateway
limits visitor sales to 100 Wh each and 20 attempts per minute across the demo.

Sign out to use the six role accounts from the private temporary file printed by the launcher.
Keep that file on the host. Follow the incident drill below for an operator and analyst session.
Ctrl+C, a sibling file named `STOP`, or two hours of elapsed time ends the lab and removes its
temporary state. Rerun the command for a fresh lab. For an automated sale and receipt check
with a temporary port, use `node scripts/demo.mjs --check`.

## Hosted demo profile

The optional [Render Blueprint](../render.yaml) is a paid fallback. The local launcher
does not use it. Applying it creates billable infrastructure even with automatic deploys
off. Check the current total for compute, PostgreSQL, storage and network before approval.
The proposed Singapore configuration is sized for short supervised demos. It has no
automatic history deletion. Monitor both 1 GB disks during use and stop the simulation
before storage is exhausted. Idle volumes and databases can still incur charges.

For an approved launch, select the reviewed revision in Render, check the proposed
resources, apply the Blueprint and use its default HTTPS address. Configure private
role credentials only if needed. Follow the sale and restart checks below. For recovery,
suspend writes, snapshot both stores, restore a matching pair in isolation and run
the [reconciliation checks](recovery.md) before switching traffic.

Use a dedicated synthetic environment. The final Docker stage (`demo`) runs one writer,
with the Python engine on loopback and the gateway on the provider's `PORT`. Use one replica,
a private PostgreSQL database, a persistent volume mounted at `/data` and a TLS endpoint.
Set the health check to `/ready`. The visitor account is enabled only in the demo profile.

| Setting | Value |
|---|---|
| `DATABASE_URL` | Private connection URL for a dedicated database |
| `ENGINE_SHARED_SECRET` | Random service key of at least 32 characters stored as a provider secret |
| `GRIDIUM_DEMO_ORIGIN` | Exact HTTPS origin without a trailing slash. Defaults to `RAILWAY_PUBLIC_DOMAIN` with HTTPS or `RENDER_EXTERNAL_URL` |
| `LAB_USERS_JSON` | Optional private [role accounts](access-matrix.md) for the team. Keep privileged credentials out of client assets |

Use the root Dockerfile with the default command. Verify `/ready`, open the site in Chrome
and complete a visitor sale. Run `node scripts/check-demo.mjs https://your-demo-host` for
one additional test sale. Restart the app and verify that the journal and database still
agree. Track storage growth and stop the lab outside demonstration windows. Rotate test
credentials and retire synthetic state together. Local Hardhat proving and settlement
drills remain isolated from the shared visitor workspace.

## Reproduce the sample incident

After the [setup steps](../README.md#setup-clean-checkout), with PostgreSQL tools available:

```sh
npm run build --prefix frontend
node frontend/scripts/check-access.mjs
```

The drill creates a temporary database and six roles, submits a 28 kW reading for a 6 kW meter, runs the
case through investigation, hold, recovery and closure, and checks what each role can see. Set
`SOC_SCREENSHOT` to a file path to capture the security view. It needs no real credentials, dataset or wallet.

It runs unattended and removes its lab when it ends. To walk through the same case by hand, start the
[protected lab](access-matrix.md) and follow the [incident playbook](incident-playbook.md).

## 90-second walkthrough script

| Time | Show | Say |
|---|---|---|
| 0–15 s | Overview, one household, the run ID | Synthetic 15-household market; fixed fee active |
| 15–35 s | Security operations with the 28 kW case | The report exceeds the meter's 6 kW rating |
| 35–55 s | Case history and the hold | That household's new trades are held; the others continue |
| 55–75 s | Fresh reading, release, auditor view | Release needs a new signed reading; the auditor sees no private values |
| 75–90 s | Comparison page | Enforcement stopped the wrong settlements and also held valid trades; the learned fee did worse than the fixed one |

## Phone replay

Open the local dashboard below 768 pixels wide. The five-step read-only replay follows the
[synthetic incident](evidence/case.json) from alert through closure. Use **Next step** to find
the rejected order and the release decision. A phone-sized first visit skips the 3D dashboard
and its live feed. Protected workspaces still require sign-in.

## Recorded walkthrough

[Watch the 72-second captioned walkthrough](evidence/incident.mp4). This silent recording uses eight
screens captured during one successful protected browser drill. Set `DEMO_FRAMES` to a private
output directory when running the drill to capture a new sequence. Use synthetic accounts only.

| Seconds | Transcript |
|---|---|
| 0–9 | Household 0 tracks demand, generation and battery charge in a 15-home simulation. |
| 9–18 | The meter reports 28 kW against a 6 kW rating. An analyst opens an investigation. |
| 18–27 | An operator places a settlement hold on Household 0 while the grid keeps running. |
| 27–36 | The gateway rejects a new 100 Wh sale. The household sees the reason and order ID. |
| 36–45 | The meter sends a fresh signed reading of 4 kW. The hold remains in place. |
| 45–54 | After reconciliation, the operator releases the hold. The rejected sale stays rejected. |
| 54–63 | The analyst closes the case. The auditor sees the order ID without private notes. |
| 63–72 | Offline replay cut incorrect settlement from 25 to 0 Wh per disputed case and held 10 valid trades. |

The final screen summarizes a separate [paired experiment](../experiments/results/v2/results.md)
with 80 disputed synthetic cases. See the [manifest](../experiments/manifest.json) and run
`python experiments/verify_archive.py` to recompute the summary and repeat the experiment in temporary storage.
The [local proof and receipt](proof-scope.md) use a separate chain fixture. The rejected simulator sale
never receives a chain receipt.
