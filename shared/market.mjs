// Exact integer constant-product quote helper matching ai-engine/market.py (Phase 4).
// Units: energy in Wh (1 kWh = 1,000 Wh), stable in micro-USDC (1 USDC = 1,000,000 micro-USDC).
export const ENERGY_SCALE = 1000n
export const STABLE_SCALE = 1000000n
export const FEE_DENOMINATOR = 10000n
export const FEE_BPS_MIN = 10n
export const FEE_BPS_MAX = 500n

export function quoteSwapInt({ energyReserveWh, stableReserveMinor, side, amountIn, feeBps }) {
    const x = BigInt(energyReserveWh)
    const y = BigInt(stableReserveMinor)
    const amtIn = BigInt(amountIn)
    const fee = BigInt(feeBps)
    if (x <= 0n || y <= 0n) return { ok: false, reason: 'Pool empty' }
    if (amtIn <= 0n) return { ok: false, reason: 'Amount must be positive' }
    if (fee < FEE_BPS_MIN || fee > FEE_BPS_MAX) return { ok: false, reason: 'Fee out of bounds' }
    if (side !== 'stable_to_energy' && side !== 'energy_to_stable') {
        return { ok: false, reason: 'Invalid side' }
    }
    const [resIn, resOut] = side === 'stable_to_energy' ? [y, x] : [x, y]
    const feeAmount = (amtIn * fee) / FEE_DENOMINATOR
    const netIn = amtIn - feeAmount
    if (netIn <= 0n) return { ok: false, reason: 'Input does not cover fee' }
    const amountOut = (resOut * netIn) / (resIn + netIn)
    if (amountOut <= 0n || amountOut >= resOut) return { ok: false, reason: 'Insufficient output or liquidity' }
    const impactBps = (netIn * FEE_DENOMINATOR) / (resIn + netIn)
    return {
        ok: true,
        side,
        amountIn: amtIn.toString(),
        feeBps: Number(fee),
        feeAmount: feeAmount.toString(),
        netAmountIn: netIn.toString(),
        amountOut: amountOut.toString(),
        priceImpactBps: Number(impactBps),
    }
}
