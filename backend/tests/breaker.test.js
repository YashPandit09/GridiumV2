const {test}=require('node:test')
const assert=require('node:assert/strict')
const {risk}=require('../market/risk')
const {surveillance}=require('../security/surveillance')
const {runId,fills}=require('../../fixtures/market-session.json')
const base={runId,step:1,fills,accounts:[{energyWh:1000,stableMinor:5000000}],
    energyReserveWh:5000000,stableReserveMinor:421000000,feeBps:134,
    physical:[{nodeId:0,loadKW:6,generationKW:1,socPct:72}]}
const deliveries=rows=>rows.map(({nodeId,commandId,deliveryId,side,amountIn,amountOut})=>
    ({nodeId,commandId,deliveryId,energyWh:side==='energy_to_stable'?amountIn:amountOut}))

test('exposure and volume use one run, with explicit quote counts, side and depth',()=>{
    const rows=[{...fills[0],quotedOut:1100},{...fills[1],quotedOut:12500000},...fills.slice(2),
        {...fills[0],runId:'foreign'}]
    const m=risk({...base,fills:rows})
    assert.equal(m.participants,5)
    assert.equal(m.concentration,3/8)
    assert.equal(m.gross,6)
    assert.equal(m.matched,2)
    assert.ok(Math.abs(m.slippage-0.15)<1e-10)
    assert.equal(m.volatility,null)
    assert.equal(m.drawdown,null)
    assert.equal(m.sellKwh,25)
    assert.equal(m.buyStable,1)
    assert.equal(risk({...base,paused:true}).buyStable,null)
})
test('equal half-hour sample deviation, peak-adjusted loss and no returns across gaps',()=>{
    const rows=[4,2,4].map((price,i)=>({...fills[0],amountIn:price*1e6,deliveryId:String(i),step:i+1}))
    const m=risk({...base,accounts:[{energyWh:3000,stableMinor:0}],step:3,fills:rows})
    assert.equal(m.returns,2)
    assert.ok(Math.abs(m.volatility-Math.SQRT2*Math.log(2))<1e-10)
    assert.ok(Math.abs(m.drawdown-0.2)<1e-10)
    rows[2].step=4
    const gap=risk({...base,step:5,fills:rows})
    assert.equal(gap.gaps,2)
    assert.equal(gap.returns,1)
    assert.equal(gap.volatility,null)
    assert.equal(gap.gross,null)
})
test('peak demand, a discharge burst and planned exit are review evidence only',()=>{
    const burst=Array.from({length:5},(_,i)=>({...fills[1],nodeId:0,amountIn:4000,
        deliveryId:'delivery-'+i,commandId:'order-'+i}))
    const rows=[...burst,...fills.slice(2)]
    const devices=[{node_id:0,device_id:'meter-0',status:'active'}]
    const input={...base,fills:rows,deliveries:deliveries(rows)}
    const alerts=surveillance(input,devices,[{runId,step:1,before:100,after:90,planned:true,id:'exit'}])
    assert.deepEqual([...new Set(alerts.map(a=>a.rule))],['Price jump','Volume or frequency','Cluster','Liquidity change'])
    assert.ok(alerts.every(a=>a.explanation && !a.hold))
    const burstAlert=alerts.find(a=>a.rule==='Volume or frequency')
    assert.match(burstAlert.observed,/20000 Wh/)
    assert.deepEqual(burstAlert.evidence[0].devices,[['meter-0','active']])
    assert.equal(burstAlert.evidence[0].conditions.socPct,72)
    assert.match(alerts.at(-1).explanation,/Planned/)
    input.deliveries[0].nodeId=3
    assert.equal(surveillance(input)[0].rule,'Ownership or delivery mismatch')
})
test('external deposits do not distort drawdown',()=>{
    // Mark drops from 10 to 9 USDC/kWh across steps 1->2 while a second wallet (nodeId 1) trades.
    // Wallet 0 holds 1 kWh + 10 USDC (equity 20 -> 19, 5.00% drawdown) with or without a 100 USDC deposit.
    const rows=[{...fills[0],nodeId:1,amountIn:10e6,deliveryId:'p1',step:1},{...fills[0],nodeId:1,amountIn:9e6,deliveryId:'p2',step:2}]
    const withoutDeposit=risk({...base,step:2,fills:rows,accounts:[{energyWh:1000,stableMinor:10e6},{energyWh:2000,stableMinor:0}]})
    const withDeposit=risk({...base,step:2,fills:rows,accounts:[{energyWh:1000,stableMinor:110e6},{energyWh:2000,stableMinor:0}],
        postings:[{runId,step:2,kind:'deposit',amount:100e6}]})
    assert.ok(Math.abs(withoutDeposit.drawdown-withDeposit.drawdown)<1e-12)
    assert.ok(withoutDeposit.drawdown>0)
})

test('drawdown accounts for cash and energy movements between observed closes',()=>{
    const trades=[10,9].map((price,i)=>({...fills[0],step:1+3*i,deliveryId:'gap'+i,amountIn:price*1e6,amountOut:1000}))
    // Before the second buy: 1 kWh and 10 USDC. A one-unit mark loss on 20 is 5%.
    for(const [kind,amount,cash,energy] of [
        ['deposit',100e6,101e6,2000],['withdrawal',1e6,0,2000],
        ['transferIn',500,1e6,2500],['transferOut',500,1e6,1500],
    ]){
        const metrics=risk({...base,step:4,fills:trades,accounts:[{energyWh:energy,stableMinor:cash}],
            postings:[{runId,step:2,kind,amount}]})
        assert.equal(metrics.returns,0)
        assert.ok(Math.abs(metrics.drawdown-0.05)<1e-12,kind+' drawdown '+metrics.drawdown)
    }
})
