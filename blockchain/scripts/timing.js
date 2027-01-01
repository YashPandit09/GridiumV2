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

function distribution(values) {
    const sorted = [...values].sort((a,b) => a-b)
    const n = sorted.length
    if (!n) return null
    return { n, median: (sorted[Math.floor((n-1)/2)] + sorted[Math.floor(n/2)]) / 2,
        p95: sorted[Math.ceil(0.95*n)-1] }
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
    // Separate sequential swap workload. Count only unique successful receipts with a pool event.
    const {amm, trader} = await setup()
    const swaps = []
    const start = performance.now()
    for (let i=0; i<20; i++) {
        const [receipt, ms] = await timed(async () =>
            (await amm.connect(trader).swapStableForEnergy(100000, 1)).wait())
        const confirmed = receipt.status === 1 && receipt.logs.some(log =>
            log.address === amm.target && log.fragment?.name === 'SwapStableForEnergy')
        swaps.push({hash: receipt.hash, ms, confirmed})
    }
    const elapsedMs = performance.now()-start
    const count = new Set(swaps.filter(r=>r.confirmed).map(r=>r.hash)).size
    const successes = repetitions.filter(r=>!r.failed)
    const report = {
        proofFailures: repetitions.length-successes.length,
        distribution: Object.fromEntries(['proveMs','verifyMs','receiptMs','gasUsed'].map(field =>
            [field, distribution(successes.map(r=>r[field]))])),
        sequential: {swaps, elapsedMs, confirmed: count, failures: swaps.length-count,
            fillsPerSecond: count*1000/elapsedMs, receiptMs: distribution(swaps.filter(r=>r.confirmed).map(r=>r.ms))},
        chain: 'Hardhat in-process, instant mining; not a public network measurement',
        host: { cpu: os.cpus()[0].model, cores: os.cpus().length, node: process.version },
        repetitions,
    }
    fs.mkdirSync(path.join(root,'reports'),{recursive:true})
    fs.writeFileSync(path.join(root, 'reports', 'chain-'+Date.now()+'.json'), JSON.stringify(report, null, 2) + '\n',
        { flag: 'wx' })
    console.log(JSON.stringify(report.repetitions))
    if (count !== swaps.length || repetitions.some(row => row.failed)) process.exitCode = 1
}

// Release the verifier worker pool so the CLI can exit after reporting.
main().finally(() => globalThis.curve_bn128?.terminate()).catch(error => {
    console.error(error)
    process.exitCode = 1
})
