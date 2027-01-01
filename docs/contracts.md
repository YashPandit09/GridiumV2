# Phase 10 local settlement

Run these commands from the project root with Node 24. The blockchain directory has its own lockfile. The drill uses Hardhat's disposable unlocked signers and local chain 31337.

```powershell
npm.cmd ci --prefix blockchain --ignore-scripts
npm.cmd run proof:build --prefix blockchain
npm.cmd run analyze --prefix blockchain
npm.cmd test --prefix blockchain
npm.cmd run node --prefix blockchain -- --hostname 127.0.0.1
```

Keep the node running. In a second terminal at the project root, deploy and settle once.

```powershell
npm.cmd run deploy:local --prefix blockchain
Set-Location blockchain
node node_modules/hardhat/internal/cli/cli.js run scripts/settle.js --network localhost
Set-Location ..
```

The deployer writes ai-engine/deployment.json with version 1, addresses, ABI, role checks, token IDs, deployment block and source fingerprint. The settlement script confirms 135 then 134 bps, checks the starting pool, quotes 10,000,000 micro-USDC and waits for the approved trader's swap. Repeating the drill requires a fresh seeded pool. Start the gateway and frontend as in the [README](../README.md). Select **Read confirmed receipts** in the auditor workspace or the local AMM Execute tab. The displayed balances should be 4,885,510 Wh and 431,000,000 micro-USDC. The simulation's trade controls use their own ledger.

The optional Python publisher runs with `python ai-engine/oracle_bridge.py` against the loopback engine on 8001. Supply the engine's ENGINE_SHARED_SECRET in the protected profile. Start it after the fixed quote drill. It polls every 30 seconds, skips paused markets and writes only changed fees through the manifest's oracle signer. Requested and confirmed bps are logged separately. A failed confirmation stops the publisher.

## Accounting and recovery

- Stable token 0 uses micro-USDC and energy token 1 uses Wh. Integer fees round down before pricing. Output is the floor of reserveOut times netIn divided by reserveIn plus netIn. The input reserve receives the gross amount.
- Initial LP shares use the floor of the geometric mean. Subsequent deposits mint the lesser proportional share count. Excess on an imbalanced deposit benefits the pool. Redemption rounds each output down. Compare reserve products across swaps separately from deposits, redemptions and penalties.
- Each node has one aggregated commitment. Its own ERC-1155 contract holds collateral. The oracle flags a failure and calls slashBadActor. The AMM clears the commitment and calls the token's restricted settlement method. Half of escrow rounded down moves to the AMM. The owner receives the remainder. Successful deliveries use completeDelivery. A failed transfer rolls back the entire resolution.
- The admin uses `control(state, account, observedBlock, reason)` under the [local market policy](market-policy.md). Trading, liquidity changes, new commitments, fee updates and penalties require an eligible caller and reconciled pool. Reads and successful collateral release remain available. The registered token and AMM are trusted counterparts. The local admin retains mint and burn powers. The surplus proof verifier is disabled in the default deployment.
- The gateway reads balances and roles at one block and saves its cursor beside the deployment manifest. One gateway owns a checkpoint. A restart verifies the deployment and cursor block hashes before appending logs keyed by chain, transaction and log index. A mismatch makes the explorer unavailable. Stop the publisher, pause the pool and compare transaction receipts, pool balances, unresolved obligations and escrow before resuming. Preserve the manifest and index with their chain history. For rollback, stop the isolated node and restore the matching application revision. Keep the simulation run separate.

## Verification

The [contract report](evidence/phase-10-settlement.json) includes a complete local receipt, the deployed ABI and reserve snapshots. The [browser runs](evidence/phase-10-browser.json) used two clean node processes with different deployment blocks. In each run the protected auditor matched the transaction hash and both reserves, and opened the matching test report. The contract test suite uses its own deployments. The fingerprint covers the two accounting contracts, Hardhat configuration and dependency lock with LF line endings.

[Hardhat output](evidence/phase-10-hardhat.txt) records four passing tests, including a 36-operation sequence, six quote fixtures, odd and even escrow amounts, role and pause checks, rejection and replay. Compiler 0.8.26 targets Cancun with optimizer runs 200. Hardhat 2.30.0 and OpenZeppelin 5.4.0 are locked. Solhint 5.2.0 reported zero errors and zero warnings under the configured checks for revision 6f09a0faf2576c25ce478a5332c3617a8196708e49b9f8c8e305790c5c35e9eb. This is local functional testing and limited static analysis. No professional audit was performed.

The development dependency audit reported 11 low and 3 moderate findings. The local-only test toolchain uses synthetic balances and isolated signers. Review those findings by 2027-01-30 before expanding its scope. Regression checks passed for 110 engine tests, 27 backend tests, frontend build and lint and six protected browser roles.
