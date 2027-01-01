const {quoteSwapInt} = require('../../shared/market.mjs')

function depth({energyReserveWh,stableReserveMinor,feeBps}) {
    const reference = stableReserveMinor/energyReserveWh/1000
    const rows = []
    for (const side of ['energy_to_stable','stable_to_energy']) {
        for (const size of [1,5,10,25,50]) {
            const sell = side==='energy_to_stable'
            const q = quoteSwapInt({energyReserveWh,stableReserveMinor,feeBps,side,amountIn:size*(sell?1000:1000000)})
            if (!q.ok) continue
            rows.push({...q,price:sell?Number(q.amountOut)/Number(q.amountIn)/1000:Number(q.amountIn)/Number(q.amountOut)/1000})
        }
    }
    return {reference,feeBps,energyReserveWh,stableReserveMinor,rows}
}
module.exports={depth}
