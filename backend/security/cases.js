const { createHash } = require('node:crypto')
const rules = require('./rules')
const revision = 'soc-1'
const lessons = {
    'Sensor fault':'Verify calibration before restoring service',
    'Policy rejection':'Review policy limits and explain rejected orders',
    'False alarm':'Review thresholds with the recorded operating conditions',
    'Suspected abuse':'Preserve supporting evidence for further review',
}
const reasons = {
    investigate: ['Check calibration', 'Check delayed delivery', 'Review disputed trades'],
    hold: ['Pending verification', 'Pending reconciliation'],
    release: ['Calibration verified', 'Delivery restored', 'Ledger verified'],
    close: ['Sensor fault', 'Policy rejection', 'False alarm', 'Suspected abuse'],
    correct: ['Evidence clarification', 'Classification correction'],
}
const transitions = {
    investigate: ['opened','investigating'], hold: ['investigating','contained'],
    release: ['contained','recovering'], close: ['recovering','closed'],
}
async function append(db,id,actor,action,details,source=null) {
    const {rows:[record]} = await db.query('SELECT $1::jsonb::text AS canonical',[{id,actor,action,details,source,revision}])
    const digest = createHash('sha256').update(record.canonical).digest('hex')
    await db.query(`INSERT INTO case_history(incident,actor,action,details,source,revision,digest)
        VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`, [id,actor,action,details,source,revision,digest])
}
async function blocked(db,id,commandId) {
    await append(db,id,'gateway','blocked',{reason:'Incident hold',orders:[{command_id:commandId,status:'rejected'}]},'blocked:'+commandId)
}
async function collect(db,run,node,device,source,observedAt,alerts) {
    const keys = [run,node,device]
    // nextSeqTx already serializes writers on the run.
    let {rows:[item]} = await db.query(`SELECT id FROM incidents WHERE run_id=$1 AND node_id=$2
        AND device IS NOT DISTINCT FROM $3 AND state <> 'closed'
        AND (last_seen > now()-interval '15 minutes' OR state='contained')
        ORDER BY last_seen DESC LIMIT 1 FOR UPDATE`,keys)
    if (!item && !alerts.length) return
    if (!item) item = (await db.query('INSERT INTO incidents(run_id,node_id,device) VALUES($1,$2,$3) RETURNING id',keys)).rows[0]
    await append(db,item.id,'system',alerts.length ? 'alert' : 'follow-up',{observedAt,alerts},source)
    await db.query('UPDATE incidents SET last_seen=clock_timestamp() WHERE id=$1',[item.id])
}
async function reading(db,r,hash,now) {
    await collect(db,r.runId,r.nodeId,r.deviceId,'reading:'+hash,r.observedAt,rules.meter(r,now))
}
async function fill(db,f) {
    if (f.nodeId == null) return
    await collect(db,f.runId,f.nodeId,null,f.eventId,f.obs,await rules.market(db,f))
}
async function orders(db,c) {
    return (await db.query(`SELECT command_id,status,reason,created_at FROM orders
        WHERE run_id=$1 AND node_id=$2 AND created_at >= $3::timestamptz-interval '15 minutes'
        ORDER BY created_at,command_id`,[c.run_id,c.node_id,c.first_seen])).rows
}
async function reconcile(db,c) {
    const keys = [c.run_id,c.node_id,c.device,c.id]
    const {rows:[r]} = await db.query(`SELECT r.* FROM readings r JOIN devices d USING(device_id,registration_version)
        WHERE r.run_id=$1 AND r.node_id=$2 AND ($3::text IS NULL OR r.device_id=$3)
        AND d.status='active' AND r.status='accepted'
        AND r.observed_at > (SELECT max(at) FROM case_history WHERE incident=$4 AND action IN ('hold','alert'))
        ORDER BY r.received_at DESC,r.id DESC LIMIT 1 FOR SHARE OF d`,keys)
    if (!r || Date.parse(r.observed_at)>Date.now() ||
        rules.meter({generationKW:r.generation_kw,observedAt:r.observed_at},Date.now()).length) return
    const pending = await db.query(`SELECT 1 FROM trade_intents WHERE run_id=$1 AND receipt IS NULL
        UNION ALL SELECT 1 FROM orders o LEFT JOIN fills f USING(run_id,command_id)
        WHERE o.run_id=$1 AND (status IN ('accepted','hold','unknown') OR (status='filled')<>(f.delivery_id IS NOT NULL))`,[c.run_id])
    if (pending.rowCount) return
    const {rows:[tick]} = await db.query('SELECT step,energy_wh,stable_minor FROM ticks WHERE run_id=$1 ORDER BY step DESC LIMIT 1',[c.run_id])
    if (!tick) return
    const {rows:[last]} = await db.query(`SELECT f.new_energy_wh,f.new_stable_minor FROM events e JOIN fills f
        ON f.command_id=e.payload->>'commandId' AND f.run_id=e.run_id
        WHERE e.run_id=$1 AND e.type='SWAP' AND e.outcome='filled' ORDER BY e.sequence DESC LIMIT 1`,[c.run_id])
    if (last && (last.new_energy_wh!==tick.energy_wh || last.new_stable_minor!==tick.stable_minor)) return
    return { reading:'reading:'+r.payload_sha256, tick, last, checks:'Fresh signed meter · no pending orders · '+
        (last ? 'reserves match latest fill' : 'initial reserves recorded, no fills') }
}
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
async function hasRecoveryAlert(db,id) {
    return (await db.query(`SELECT 1 FROM case_history WHERE incident=$1 AND action='alert'
        AND at > (SELECT max(at) FROM case_history WHERE incident=$1 AND action='release')`,[id])).rowCount > 0
}
async function decide(db,id,actor,action,body) {
    const {rows:[c]} = await db.query('SELECT * FROM incidents WHERE id::text=$1 FOR UPDATE',[id])
    if (!c) return false
    const {reason,note,evidence} = body || {}
    const target = transitions[action]
    const valid = reasons[action]?.includes(reason) && typeof note==='string' && note.trim() && note.length<=1200 &&
        typeof evidence==='string' && (await db.query('SELECT 1 FROM case_history WHERE incident=$1 AND evidence::text=$2',[id,evidence])).rowCount
    const recoveryAlert = c.state==='recovering' && await hasRecoveryAlert(db,c.id)
    const allowed = action==='correct' || target?.[0]===c.state ||
        (action==='close' && c.state==='investigating' && reason==='False alarm') ||
        (action==='hold' && recoveryAlert)
    const blockedClose = action==='close' && recoveryAlert
    const recovery = valid && allowed && !blockedClose && action==='release' ? await reconcile(db,c) : null
    if (!valid || !allowed || blockedClose || (action==='release' && !recovery)) {
        await append(db,id,actor,'denied',{reason:blockedClose?'Active alert during recovery':action+' denied',evidence:valid ? evidence : null})
        return false
    }
    const details = {reason,note,evidence,recovery,orders:await orders(db,c)}
    if (action==='hold') details.reviewAt = new Date(Date.now()+900000).toISOString()
    await append(db,id,actor,action,details)
    if (target) await db.query('UPDATE incidents SET state=$2 WHERE id=$1',[id,target[1]])
    return true
}
async function view(db,c,actor,purpose) {
    const restricted = purpose==='review' && (actor.startsWith('analyst:') || actor.startsWith('operator:'))
    const history = (await db.query('SELECT * FROM case_history WHERE incident=$1 ORDER BY seq',[c.id])).rows
    const timeline = history.map(({details,...entry}) => restricted ? {...entry,...details} : {
        ...entry, reason:details.reason, reference:details.evidence, observedAt:details.observedAt,
        alerts:details.alerts?.map(({rule,severity})=>({rule,severity})),
        orders:details.orders?.map(({command_id,status})=>({command_id,status})),
        checks:details.recovery?.checks, reviewAt:details.reviewAt,
        lesson:entry.action==='close' ? lessons[details.reason] : undefined,
    })
    const result = {...c,timeline,classification:restricted?'restricted':'redacted',
        analyst:timeline.find(e=>e.action==='investigate')?.actor,
        operator:timeline.find(e=>e.action==='hold')?.actor,
        severity:timeline.some(e=>e.alerts?.some(a=>a.severity==='high'))?'high':'medium',
        impact:{blockedOrders:timeline.filter(e=>e.action==='blocked').flatMap(e=>e.orders.map(o=>o.command_id)),
            holdActive:c.state==='contained'}}
    if (restricted) {
        result.orders = await orders(db,c)
        result.recoveryAlert = c.state==='recovering' && await hasRecoveryAlert(db,c.id)
        result.readings = (await db.query(`SELECT observed_at,generation_kw,load_kw,soc_pct,device_id,
            CASE WHEN observed_at > now() THEN 'future' WHEN observed_at < now()-interval '20 seconds'
                 THEN 'stale' ELSE 'fresh' END AS freshness FROM readings
            WHERE run_id=$1 AND node_id=$2 ORDER BY received_at DESC LIMIT 10`,[c.run_id,c.node_id])).rows
    }
    const {rows:[access]} = await db.query(`INSERT INTO case_access(incident,actor,purpose,copy)
        VALUES($1,$2,$3,$4) RETURNING id,at,actor,purpose`,[c.id,actor,purpose,purpose==='review'?null:result])
    return {...result,access}
}
function mount(app,store,guard,healthy) {
    const validId = (req,res,next) => uuidPattern.test(req.params.id) ? next() : res.sendStatus(400)
    const route = fn => async(req,res) => {
        // A concurrent meter or market event can invalidate this snapshot.
        // Retry only transactions PostgreSQL explicitly aborted, never uncertain writes.
        for (let attempt=0; attempt<3; attempt++) {
            try {
                const data = await store.withTx(async db => {
                    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ')
                    return fn(db,req,req.session.role+':'+req.session.userId)
                })
                return data ? res.json(data) : res.sendStatus(409)
            } catch (error) {
                if (!['40001','40P01'].includes(error.code) || attempt===2) return res.sendStatus(503)
            }
        }
    }
    app.get('/security',guard('case:list'),route(async(db,req,actor)=>{
        const {rows} = await db.query('SELECT * FROM incidents ORDER BY last_seen DESC')
        const cases = []
        for (const c of rows) cases.push(await view(db,c,actor,'review'))
        return {cases,reasons,recommendations:process.env.SOC_RECOMMENDATIONS!=='0'}
    }))
    app.post('/security/:id/export',guard('case:list'),validId,route(async(db,req,actor)=>{
        const {rows:[c]} = await db.query('SELECT * FROM incidents WHERE id::text=$1',[req.params.id])
        return c && view(db,c,actor,'incident review')
    }))
    for (const action of Object.keys(reasons)) {
        const permission = ['hold','release'].includes(action) ? 'case:approve_'+action : 'case:investigate'
        app.post('/security/:id/'+action,guard(permission),validId,route(async(db,req,actor)=>{
            if (action==='release' && !healthy()) {
                const {rows:[c]} = await db.query('SELECT id FROM incidents WHERE id::text=$1 FOR UPDATE',[req.params.id])
                if (c) await append(db,c.id,actor,'denied',{reason:'Recovery feed unavailable'})
                return false
            }
            return decide(db,req.params.id,actor,action,req.body)
        }))
    }
}
module.exports = { reading,fill,decide,view,mount,blocked }
