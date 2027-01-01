# Phase 11 surplus proof and case integrity

## Statement

One half-hour fixture uses integer Wh. The circuit constrains solar, load and surplus to 0 through 65,535 and proves solar minus load equals surplus. Its two public signals are surplus Wh and a 64-bit allocation identifier. The AMM accepts positive amounts only. A fixture with 8 Wh generated, 3 Wh consumed, zero battery change, losses and prior sales yields 5 Wh. The trader pairs it with 421 micro-USDC, matching the seeded pool ratio.

The development oracle preauthorizes the synthetic interval as allocation 1 for one trader for an hour with a non-zero `intervalKey` digest (`keccak256(abi.encode(runId, nodeId, deviceId, interval))`). The eligibility check rejects prior sales, battery changes, losses and duplicate interval keys. The AMM enforces owner, amount, expiry, one use of the record, and one allocation ID per `intervalKey` (`intervalAllocations[intervalKey] == 0`), emitting `SurplusAuthorized`. A second `authorizeSurplus` call reusing the same `intervalKey` under a different allocation ID reverts with `Interval already allocated`. The oracle remains trusted to map each physical meter interval to one consistent `intervalKey`. A matching difference can come from other private numbers. This proves arithmetic consistency only. The fixture has no cryptographic binding to an enrolled meter's accepted reading. Ordinary liquidity deposits, swaps and simulation trades use separate paths.

## Run the demonstration

Follow the [build instructions](../blockchain/circuits/README.md). Start a fresh loopback node with `npm.cmd run node --prefix blockchain -- --hostname 127.0.0.1`. In another terminal run `npm.cmd run proof:local --prefix blockchain`. This writes the local manifest and anchors the [redacted lab case](evidence/case.json). To use another approved redacted export, set REDACTED_CASE to its absolute path before deployment. Review its contents first.

Start the gateway in the loopback lab profile with SERVE_STATIC=true. Open /zk-terminal, enter 8 and 3, then choose **Prove and deposit locally**. The simulated trader is an unlocked Hardhat signer. The browser worker checks artifact hashes, proves locally and verifies the public statement before sending the contract transaction. The UI requires a successful receipt, the expected deposit event and a spent allocation. An unavailable deployment, expired authorization or failed proof cannot produce a verified deposit. The plain Phase 10 deployment uses a zero verifier.

For a repeatable browser check, set CHROME_PATH to Chromium and run `node frontend/scripts/check-proof.mjs` against a fresh proof deployment before using the allocation manually. The script starts a disposable gateway. Set PROOF_CAPTURE to a path to save the redacted request list. Set PROOF_REPORT to an absolute path before the Hardhat tests to retain contract receipts.

## Independent case comparison

Use **Audit the anchored lab case** in the protected auditor workspace or local terminal. Select the original JSON file. The browser independently recomputes the version 1 SHA-256 digest over UTF-8 JSON with alphabetically sorted object keys, array order preserved and compact JavaScript JSON encoding. The envelope contains version 1, scope gridium-case-export and a records array containing the entire export including access metadata. Re-exporting creates a distinct copy.

The registry accepts only the custodian's digest. The browser checks the deployment block, receipt, event, custodian and anchor timestamp against the loopback RPC. A different copy reports inconsistent. Missing chain evidence reports unavailable. This checks integrity relative to the trusted deployment manifest and local node. It establishes neither measurement accuracy nor the identity of a person behind a wallet.

## Disclosure and evidence

The device worker uses private inputs in memory. The transaction exposes the allocation, `intervalKey` digest, sender, surplus, paired stable amount, proof and LP shares. The gateway serves the manifest. Server proving is disabled. The Phase 7 signed telemetry path separately receives raw measurements and retains them in restricted PostgreSQL storage under the [recovery procedure](recovery.md). Case copies stay off-chain. The batch digest, custodian address, transaction and timestamp are public on the local chain. Archived redacted exports in `case_access` are verified to reconstruct and match their original SHA-256 digest after PostgreSQL `pg_dump`/`pg_restore` in `backend/tests/cases.test.js` (normalizing `Date` serialization inside `backend/security/evidence.js`).

| Surface | Private inputs (`total_solar`, `total_load`, raw meter readings, private notes) | Public / emitted fields |
| --- | --- | --- |
| Browser worker memory | Held transiently during Groth16 proving | Never persisted to storage |
| Browser network / RPC | Absent (verified in `check-proof.mjs`) | Proof `(a, b, c)`, `[surplus, allocation]`, `stableIn`, wallet address |
| Browser console | Absent (verified in `check-proof.mjs`) | Status UI text only |
| Gateway responses & logs | Absent (verified across `/health`, `/chain/proof`, `/chain/local`, stdout/stderr) | Deployment manifest, contract addresses, event metadata |
| Redacted exports (`case.json`) | Absent (`observed`, `note`, `generation_kw`, `signatureB64` stripped) | Rule names, decisions, digests, access metadata |
| Local chain events | Absent | `SurplusAuthorized`, `SurplusDeposited`, `Anchored` digest & timestamp |

Use synthetic data only.

- [Build manifest](evidence/phase-11-build.json) records the compiler, proving tools and artifact digests.
- [Contract receipts](evidence/phase-11-receipt.json) include successful and rejected transactions, the authorization checks and comparison outcomes. The pool reached 5,000,005 Wh and 421,000,421 micro-USDC. The trader received 45 LP shares.
- [Browser capture](evidence/phase-11-network.json) records a separate deployment. It covers unavailable artifacts, a confirmed deposit, replay denial and original and edited case copies.
- [Settlement regression](evidence/phase-11-regression.json) exercises the ordinary pool with proof verification disabled.

To roll back, stop the disposable node, retain its manifest, receipts and evidence copy, then deploy the [ordinary local pool](contracts.md) on a fresh node. Its simulation controls remain independently available.
