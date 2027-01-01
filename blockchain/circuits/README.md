# Local surplus circuit

Use Node 24 and the blockchain lockfile. From the repository root run the following before compiling Solidity or building the frontend.

```powershell
npm.cmd ci --prefix blockchain --ignore-scripts
npm.cmd run proof:build --prefix blockchain
npm.cmd run analyze --prefix blockchain
npm.cmd test --prefix blockchain
npm.cmd run build --prefix frontend
```

The shell wrapper build.sh invokes the same Node build. Circom2 0.2.22 runs Circom 2.2.2. SnarkJS 0.7.6 prepares local development parameters and a Groth16 key, checks it against the circuit, exports the verification key and generates EnergyProofVerifier.sol. The build normalizes the Solidity contract name and compiler pragma. The browser assets and SHA-256 manifest go in frontend/public/proof. Intermediate files stay in blockchain/artifacts/proof.

Each setup uses fresh randomness. Rebuild the frontend and redeploy together after regeneration. A missing or mismatched asset stops proving. The setup runs on one machine for synthetic test data. See the [statement and lab procedure](../../docs/proof-scope.md).
