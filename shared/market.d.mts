export const ENERGY_SCALE: bigint
export const STABLE_SCALE: bigint
export const FEE_DENOMINATOR: bigint
export const FEE_BPS_MIN: bigint
export const FEE_BPS_MAX: bigint

export interface QuoteSwapParams {
    energyReserveWh: number | bigint
    stableReserveMinor: number | bigint
    side: 'stable_to_energy' | 'energy_to_stable'
    amountIn: number | bigint
    feeBps: number | bigint
}

export type QuoteSwapResult =
    | { ok: false; reason: string }
    | {
        ok: true
        side: 'stable_to_energy' | 'energy_to_stable'
        amountIn: string
        feeBps: number
        feeAmount: string
        netAmountIn: string
        amountOut: string
        priceImpactBps: number
    }

export function quoteSwapInt(params: QuoteSwapParams): QuoteSwapResult
