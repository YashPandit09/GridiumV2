# Demonstration guide

All data is synthetic. Use disposable accounts only.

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

The video has not been recorded.
