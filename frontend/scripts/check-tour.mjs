import assert from 'node:assert/strict'
import record from '../src/tour.json' with {type:'json'}
import {project,validate} from '../src/tour.mjs'

for(const mutate of [
    r=>r.events.reverse(),r=>r.frames.splice(4,1),r=>r.events[0].note='private',
    r=>r.sale.deliveryId='unrelated',r=>r.frames[0][5]=101,r=>r.sale.credit=-1,
]) {
    const bad=structuredClone(record)
    mutate(bad)
    assert.throws(()=>validate(bad))
}
const before=project(10)
assert.equal(before.fill,null)
assert.equal(project(12).flow,true)
assert.equal(project(25).flow,false)
assert.equal(project(38).held,true)
assert.equal(project(43).blocked,null)
assert.equal(project(44).blocked,record.rejected.commandId)
assert.equal(project(52).decision,'denied')
assert.equal(project(59).decision,'follow-up')
assert.equal(project(65).held,true)
assert.equal(project(66).held,false)
assert.equal(project(90).decision,'close')
assert.deepEqual(project(90).fill,project(12).fill)
assert.deepEqual(project(10),before)
let step=0
for(let t=0;t<=90;t+=0.1){
    const frame=project(t)
    assert.equal(frame.nodes.length,15)
    assert.ok(frame.step>=step && (!step || frame.step<=step+1))
    step=frame.step
}
console.log('PASS single-run telemetry, receipt, incident transitions, redaction and seek')
