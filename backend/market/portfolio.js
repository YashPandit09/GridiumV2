const SLOT = 'energy-1'
const HALF_HOUR = 1800000
const START = Date.UTC(2000,0,1)

function normalize(rows,runId,slot=SLOT) {
    const seen = new Map()
    for (const [index,row] of rows.entries()) {
        if (row.runId!==runId || (row.slot ?? SLOT)!==slot || row.status!=='filled') continue
        const {deliveryId,commandId,nodeId,side,amountIn,amountOut,feeAmount,step,feeBps}=row
        if (!deliveryId || !commandId || !['stable_to_energy','energy_to_stable'].includes(side) ||
            ![amountIn,amountOut,feeAmount,step].every(Number.isSafeInteger) ||
            amountIn<=0 || amountOut<=0 || feeAmount<0 || feeAmount>=amountIn || step<1) throw Error('Incomplete fill')
        const buy = side==='stable_to_energy'
        const energyWh = buy ? amountOut : amountIn
        const stableMinor = buy ? amountIn : amountOut
        const time = row.time ?? START+(step-1)*HALF_HOUR
        if (!Number.isSafeInteger(time)) throw Error('Invalid event time')
        const fill = {runId,slot,time,step,commandId,deliveryId,nodeId,side,energyWh,stableMinor,priceImpactBps:row.priceImpactBps,
            feeAmount,feeBps,feeUnit:buy?'micro-USDC':'Wh',price:stableMinor/energyWh/1000,
            ...(Number.isSafeInteger(row.sequence)?{sequence:row.sequence}:{})}
        const prior = seen.get(deliveryId)
        if (prior && JSON.stringify(prior.fill)!==JSON.stringify(fill)) throw Error('Conflicting delivery')
        if (!prior) seen.set(deliveryId,{fill,sequence:row.sequence??index})
    }
    return [...seen.values()].sort((a,b)=>a.fill.time-b.fill.time || a.sequence-b.sequence).map(entry=>entry.fill)
}

function candles(fills,clock) {
    const buckets = new Map()
    for (const fill of fills) {
        if (fill.time>clock) continue
        const time = Math.floor(fill.time/HALF_HOUR)*HALF_HOUR
        const price = fill.price
        const candle = buckets.get(time) ?? {time,open:price,high:price,low:price,volumeWh:0,valueMinor:0}
        candle.high = Math.max(candle.high,price)
        candle.low = Math.min(candle.low,price)
        candle.close = price
        candle.volumeWh += fill.energyWh
        candle.valueMinor += fill.stableMinor
        buckets.set(time,candle)
    }
    const end = Math.floor(clock/HALF_HOUR)*HALF_HOUR
    const start = Math.max(end-499*HALF_HOUR,buckets.keys().next().value??end)
    const series = []
    for(let time=start;time<=end;time+=HALF_HOUR) series.push(buckets.get(time)??{time})
    return series
}

// Round disposed cost down to micro-units. The final disposal consumes any remainder.
function applyLedger(opening,rows) {
    let {energyWh,stableMinor,collateralMinor=0,shares=0} = opening
    let cost = opening.costMinor ?? (energyWh ? null : 0)
    let realized = 0, cashFlowMinor = 0, feeWh = 0, feeMinor = 0
    function acquire(quantity,basis) {
        cost = basis==null || cost==null ? null : cost+basis
        energyWh+=quantity
    }
    function dispose(quantity,proceeds) {
        if (quantity>energyWh || quantity<=0) throw Error('Invalid disposal')
        const basis = cost===null ? null : Number(BigInt(cost)*BigInt(quantity)/BigInt(energyWh))
        if (proceeds!=null) realized = basis===null || realized===null ? null : realized+proceeds-basis
        energyWh-=quantity
        if (basis!==null) cost-=basis
        if (!energyWh) cost=0
    }
    for(const row of rows) {
        if (row.side==='stable_to_energy') {
            acquire(row.energyWh,row.stableMinor)
            stableMinor-=row.stableMinor
            feeMinor+=row.feeAmount
        } else if (row.side==='energy_to_stable') {
            dispose(row.energyWh,row.stableMinor)
            stableMinor+=row.stableMinor
            feeWh+=row.feeAmount
        } else {
            if (!Number.isSafeInteger(row.amount) || row.amount<=0) throw Error('Invalid ledger movement')
            const amount=row.amount
            switch(row.kind) {
                case 'deposit': stableMinor+=amount; cashFlowMinor+=amount; break
                case 'withdrawal': stableMinor-=amount; cashFlowMinor-=amount; break
                case 'lock': stableMinor-=amount; collateralMinor+=amount; break
                case 'release': stableMinor+=amount; collateralMinor-=amount; break
                case 'sharesIn': shares+=amount; break
                case 'sharesOut': shares-=amount; break
                case 'transferIn': acquire(amount,row.costMinor); break
                case 'transferOut': case 'expiry': case 'delivery': dispose(amount); break
                default: throw Error('Unknown posting')
            }
        }
        if (![energyWh,stableMinor,collateralMinor,shares].every(v=>Number.isSafeInteger(v)&&v>=0))
            throw Error('Unreconciled position')
    }
    return {energyWh,stableMinor,collateralMinor,shares,feeWh,feeMinor,cashFlowMinor,cost,realized}
}

function portfolio({nodeId,runId,clock,fills,opening,postings=[],slot=SLOT}) {
    const eligible = row=>row.runId===runId && row.slot===slot && row.time<=clock
    const market = fills.filter(eligible)
    const own = market.filter(f=>f.nodeId===nodeId)
    const movements = postings.filter(p=>eligible(p) && p.nodeId===nodeId)
    const mark = market.at(-1)
    const age = mark ? clock-mark.time : null
    const ordered = [
        ...own.map((row,idx)=>({row,time:row.time,hasSeq:Number.isSafeInteger(row.sequence),seq:row.sequence,fallback:idx})),
        ...movements.map((row,idx)=>({row,time:row.time,hasSeq:Number.isSafeInteger(row.sequence),seq:row.sequence,fallback:own.length+idx})),
    ].sort((a,b)=>a.time-b.time || (a.hasSeq&&b.hasSeq?a.seq-b.seq:0) || a.fallback-b.fallback)
    const {energyWh,stableMinor,collateralMinor,shares,feeWh,feeMinor,cashFlowMinor,cost,realized} =
        applyLedger(opening,ordered.map(entry=>entry.row))
    const stale = age===null || age>2*HALF_HOUR
    const marketValue = stale ? null : Number(BigInt(energyWh)*BigInt(mark.stableMinor)/BigInt(mark.energyWh))
    return {nodeId,runId,slot,clock,energyWh,stableMinor,collateralMinor,shares,feeWh,feeMinor,
        cashFlowMinor,costMinor:cost,average:energyWh && cost!==null ? cost/energyWh/1000 : null,
        realizedMinor:realized,unrealizedMinor:marketValue===null || cost===null ? null : marketValue-cost,
        mark:mark?.price??null,markAgeMs:age,stale,opening,movements,fills:own}
}
module.exports={applyLedger,normalize,candles,portfolio,SLOT,START,HALF_HOUR}
