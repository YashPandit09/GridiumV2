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
    const futureArgs={...args,accounts:[{energyWh:101000,stableMinor:96000000}],
        postings:[{runId,slot:'energy-1',nodeId:0,kind:'deposit',amount:1,step:3}]}
    assert.throws(()=>project(futureArgs,0,true),/Invalid market clock/)
    const buy=depth(args).rows.find(q=>q.side==='stable_to_energy' && q.amountIn==='10000000')
    assert.equal(buy.amountOut,'114490')
    assert.equal(buy.feeAmount,'134000')
})

test('same-timestamp ordering preserves exact sequence across fills and movements',()=>{
    // Exact repro: sell 1 kWh for 6 stable units and withdraw 1 stable unit at the SAME timestamp.
    const sale={runId:'seq',slot:'energy-1',step:1,nodeId:0,commandId:'s1',deliveryId:'d1',
        status:'filled',side:'energy_to_stable',amountIn:1000,amountOut:6000000,feeAmount:0,feeBps:0,time:START,sequence:2}
    const withdraw={runId:'seq',slot:'energy-1',nodeId:0,kind:'withdrawal',amount:1000000,time:START,sequence:3}
    const opening={energyWh:1000,stableMinor:0,costMinor:4000000}
    const ok=portfolio({nodeId:0,runId:'seq',clock:START,opening,fills:normalize([sale],'seq'),postings:[withdraw]})
    assert.deepEqual([ok.stableMinor,ok.energyWh,ok.realizedMinor,ok.cashFlowMinor],[5000000,0,2000000,-1000000])
    // Reversing the sequence (withdrawal before sale) must fail with Unreconciled position.
    const earlyWithdraw={...withdraw,sequence:1}
    assert.throws(()=>portfolio({nodeId:0,runId:'seq',clock:START,opening,fills:normalize([sale],'seq'),postings:[earlyWithdraw]}),
        /Unreconciled position/)
    // Full movement set: deposit, lock, release, sharesIn, sharesOut, transferIn, transferOut, expiry, delivery.
    const full=[
        {runId:'seq',slot:'energy-1',nodeId:0,kind:'deposit',amount:10000000,time:START,sequence:1},
        {runId:'seq',slot:'energy-1',nodeId:0,kind:'lock',amount:3000000,time:START,sequence:4},
        {runId:'seq',slot:'energy-1',nodeId:0,kind:'release',amount:1000000,time:START,sequence:5},
        {runId:'seq',slot:'energy-1',nodeId:0,kind:'sharesIn',amount:50,time:START,sequence:6},
        {runId:'seq',slot:'energy-1',nodeId:0,kind:'sharesOut',amount:20,time:START,sequence:7},
        {runId:'seq',slot:'energy-1',nodeId:0,kind:'transferIn',amount:500,costMinor:2000000,time:START,sequence:8},
        {runId:'seq',slot:'energy-1',nodeId:0,kind:'transferOut',amount:100,time:START,sequence:9},
        {runId:'seq',slot:'energy-1',nodeId:0,kind:'expiry',amount:100,time:START,sequence:10},
        {runId:'seq',slot:'energy-1',nodeId:0,kind:'delivery',amount:100,time:START,sequence:11},
    ]
    const fullAcc=portfolio({nodeId:0,runId:'seq',clock:START,opening,fills:normalize([sale],'seq'),postings:[withdraw,...full]})
    assert.deepEqual([fullAcc.stableMinor,fullAcc.collateralMinor,fullAcc.shares,fullAcc.energyWh],
        [13000000,2000000,30,200])
})

test('complete statement reconstructs identically after PostgreSQL dump and restore',async t=>{
    const path=require('node:path')
    const {startTempPostgres}=require('../db/pg_local')
    const {createStore}=require('../db/store')
    const pg=await startTempPostgres()
    const src=createStore(pg.connectionString)
    let dst
    t.after(async()=>{await dst?.close();await src.close();pg.stop()})
    await src.migrate()
    const run='stmt-recover'
    const deposit={postingId:'p-dep',runId:run,nodeId:0,slot:'energy-1',kind:'deposit',amount:2000000,step:1,time:START}
    await src.recordEvent({eventId:run+':posting:p-dep',runId:run,step:1,source:'market',type:'POSTING',outcome:'recorded',payload:deposit})
    await src.recordOrderAndFill({runId:run,commandId:'s-rec',side:'energy_to_stable',amountIn:1000,minAmountOut:1,
        feeBps:100,step:1,nodeId:0,actor:'prosumer:0',status:'filled',
        fill:{deliveryId:'d-rec',amountIn:1000,amountOut:6000000,feeAmount:10,newEnergyReserveWh:5001000,newStableReserveMinor:415000000}})
    const withdraw={postingId:'p-wd',runId:run,nodeId:0,slot:'energy-1',kind:'withdrawal',amount:1000000,step:1,time:START}
    await src.recordEvent({eventId:run+':posting:p-wd',runId:run,step:1,source:'market',type:'POSTING',outcome:'recorded',payload:withdraw})
    async function rebuild(store){
        const {rows:fillRows}=await store.pool.query(`
            SELECT e.sequence::bigint AS sequence,o.step,o.side,o.status,o.node_id AS "nodeId",
                o.run_id AS "runId",o.command_id AS "commandId",f.delivery_id AS "deliveryId",
                f.amount_in::float8 AS "amountIn",f.amount_out::float8 AS "amountOut",
                f.fee_amount::float8 AS "feeAmount",o.fee_bps AS "feeBps"
            FROM events e JOIN fills f ON f.run_id=e.run_id AND f.command_id=e.payload->>'commandId'
            JOIN orders o ON o.run_id=f.run_id AND o.command_id=f.command_id
            WHERE e.run_id=$1 AND e.type='SWAP' AND e.outcome='filled' ORDER BY e.sequence`,[run])
        const {rows:postingRows}=await store.pool.query(`
            SELECT sequence::bigint AS sequence,step,payload FROM events
            WHERE run_id=$1 AND type='POSTING' ORDER BY sequence`,[run])
        return portfolio({nodeId:0,runId:run,clock:START,opening:{energyWh:100000,stableMinor:0},
            fills:normalize(fillRows.map(r=>({...r,sequence:Number(r.sequence)})),run),
            postings:postingRows.map(r=>({...r.payload,sequence:Number(r.sequence)}))})
    }
    const before=await rebuild(src)
    assert.equal(before.stableMinor,7000000)
    assert.equal(before.energyWh,99000)
    assert.equal(before.cashFlowMinor,1000000)
    for (const [kind,amount] of [['lock',4000],['sharesIn',25],['transferIn',300],['expiry',50]]) {
        const event={eventId:run+':posting:'+kind,runId:run,step:1,source:'market',type:'POSTING',
            outcome:'recorded',payload:{...deposit,postingId:kind,kind,amount}}
        await src.recordEvent(event)
        await src.recordEvent(event)
    }
    const expected={energyWh:99250,stableMinor:106996000,collateralMinor:4000,shares:25}
    assert.deepEqual((await src.replayRun(run)).reconstructed.wallets[0],expected)
    const dump=path.join(pg.tmpRoot,'stmt.dump')
    pg.dumpCustom(pg.dbName,dump)
    dst=createStore(pg.createDatabase('stmt_restore'))
    pg.restoreCustom('stmt_restore',dump)
    assert.deepEqual((await dst.replayRun(run)).reconstructed.wallets[0],expected)
    assert.deepEqual(await rebuild(dst),await rebuild(src))
})
