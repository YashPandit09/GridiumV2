const {test}=require('node:test')
const assert=require('node:assert/strict')
const {normalize,candles,portfolio,START,HALF_HOUR}=require('../market/portfolio')
const {project,worked}=require('../market/terminal')
const {depth}=require('../market/depth')
const {runId,fills,accounting}=require('../../fixtures/market-session.json')

test('one five-fill candle survives duplicate, refresh, fee update and run rotation',()=>{
    const expected={time:START,open:4,high:6,low:3,close:6,volumeWh:8000,valueMinor:39000000}
    const rows=[...fills,fills.at(-1),{runId,status:'quoted'}, {...fills[0],runId:'other'},
        {...fills[0],slot:'next'}, {runId,type:'FEE',feeBps:500}]
    assert.deepEqual(candles(normalize(rows,runId),START),[expected])
    assert.deepEqual(worked().candles,[expected])
    assert.throws(()=>normalize([...fills,{...fills[0],amountIn:42}],runId),/Conflicting/)
})
test('501st bucket, late fill, empty interval and latest mark',()=>{
    const rows=Array.from({length:501},(_,i)=>({...fills[0],step:i+1,deliveryId:String(i)}))
    rows.splice(498,1)
    const clock=START+500*HALF_HOUR
    const before=candles(normalize(rows,runId),clock)
    const after=candles(normalize([...rows,{...fills[4],step:500}],runId),clock)
    assert.equal(after.length,500)
    assert.equal(after[0].time,START+HALF_HOUR)
    assert.deepEqual(after.at(-3),{time:clock-2*HALF_HOUR})
    assert.equal(after.at(-2).close,6)
    assert.deepEqual(before.at(-1),after.at(-1))
    assert.equal(after.at(-1).time,clock)
    assert.equal(after.at(-1).close,4)
})
test('weighted basis, mark, cash flow, collateral, transfers and slots',()=>{
    const a=worked().account
    assert.deepEqual([a.average,a.stableMinor,a.energyWh,a.costMinor,a.realizedMinor,a.unrealizedMinor],
        [4,5000000,3000,12000000,2000000,3000000])
    const args={...accounting,nodeId:0,runId,clock:START+2,fills:normalize(accounting.fills,runId)}
    const more=portfolio({...args,postings:[...args.postings,{...args.postings[0],amount:1000000}]})
    assert.equal(more.realizedMinor,a.realizedMinor)
    assert.equal(more.unrealizedMinor,a.unrealizedMinor)
    assert.equal(portfolio({...args,clock:START+3*HALF_HOUR}).unrealizedMinor,null)
    const postings=[...args.postings,...['lock','sharesIn','delivery','expiry'].map(kind=>({
        ...args.postings[1],kind,time:START+2,amount:100}))]
    const adjusted=portfolio({...args,postings})
    assert.deepEqual([adjusted.collateralMinor,adjusted.shares,adjusted.energyWh],[100,100,2800])
    assert.equal(portfolio({...args,slot:'other'}).energyWh,0)
})
test('fees are included once, live wallets reconcile and divergence fails closed',()=>{
    const row={...fills[0],feeAmount:50000}
    const args={runId,fills:[row],clock:new Date(START).toISOString(),accounts:[{energyWh:101000,stableMinor:96000000}],
        energyReserveWh:5000000,stableReserveMinor:421000000,feeBps:134}
    const {account}=project(args,0,true)
    assert.equal(account.feeMinor,50000)
    assert.equal(account.costMinor,null)
    assert.equal(account.stableMinor,96000000)
    assert.equal(project(args,undefined,true).fills.length,0)
    args.accounts[0].energyWh++
    assert.throws(()=>project(args,0,true),/mismatch/)
    const buy=depth(args).rows.find(q=>q.side==='stable_to_energy' && q.amountIn==='10000000')
    assert.equal(buy.amountOut,'114490')
    assert.equal(buy.feeAmount,'134000')
})
