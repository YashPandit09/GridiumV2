// Phase 14: three local repetitions of proof generation, verification and deposit receipt.
// Run from blockchain/ with `npx hardhat run scripts/timing.js` (in-process chain).
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { performance } = require('node:perf_hooks')
const { ethers } = require('hardhat')
const { groth16 } = require('snarkjs')
const { setup } = require('./proof')

const root = path.resolve(__dirname, '../..')
const dir = path.join(root, 'frontend/public/proof')

async function timed(work) {
    const start = performance.now()
    const value = await work()
    return [value, Math.round((performance.now() - start) * 10) / 10]
}

async function main() {
    const key = JSON.parse(fs.readFileSync(path.join(dir, 'key.json')))
    const repetitions = []
    for (let repetition = 1; repetition <= 3; repetition++) {
        const row = { repetition }
        try {
            const { amm, trader } = await setup()
            const [{ proof, publicSignals }, proveMs] = await timed(() => groth16.fullProve(
                { total_solar: 8, total_load: 3, allocation: 1 }, dir + '/energy.wasm', dir + '/energy.zkey',
                undefined, undefined, { singleThread: true }))
            const [valid, verifyMs] = await timed(() => groth16.verify(key, publicSignals, proof))
            if (!valid) throw Error('Proof did not verify')
            const [a, b, c] = JSON.parse('[' + await groth16.exportSolidityCallData(proof, publicSignals) + ']')
            const [receipt, receiptMs] = await timed(async () =>
                (await amm.connect(trader).addLiquidityWithProof(1, 5, 421, a, b, c)).wait())
            Object.assign(row, { proveMs, verifyMs, receiptMs, gasUsed: Number(receipt.gasUsed), failed: false })
        } catch (error) {
            Object.assign(row, { failed: true, error: String(error.message).slice(0, 200) })
        }
        repetitions.push(row)
    }
    const report = {
        chain: 'Hardhat in-process, instant mining; not a public network measurement',
        host: { cpu: os.cpus()[0].model, cores: os.cpus().length, node: process.version },
        repetitions,
    }
    fs.writeFileSync(path.join(root, 'experiments/results/v1/chain.json'), JSON.stringify(report, null, 2) + '\n',
        { flag: 'wx' })
    console.log(JSON.stringify(report.repetitions))
    if (repetitions.some(row => row.failed)) process.exitCode = 1
}

main().catch(error => {
    console.error(error)
    process.exitCode = 1
})
