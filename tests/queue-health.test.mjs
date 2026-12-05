import test from 'node:test';
import assert from 'node:assert/strict';
import {queueKinds,assessQueueHealth,DEFAULT_QUEUE_LAG_MS,EXPIRED_LEASE_GRACE_MS} from '../lib/server/queue-health.mjs';
const now=new Date('2026-12-05T12:00:00Z');
const enabled=Object.fromEntries(queueKinds.map(k=>[k,true]));
const empty=()=>queueKinds.map(kind=>({kind,ready:0n,scheduled:0n,running:0n,expired:0n,dead:0n,oldestReadyAgeMs:0n,oldestExpiredAgeMs:0n}));
const patch=(kind,fields)=>empty().map(x=>x.kind===kind?{...x,...fields}:x);
test('healthy empty queues, future provider backoff and live leases do not create false alarms',()=>{
 const r=assessQueueHealth(patch('sources',{scheduled:80n,running:3n}),enabled,now);
 assert.equal(r.state,'current');assert.equal(r.ok,true);assert.equal(r.queues[0].scheduled,80);
 assert.doesNotThrow(()=>JSON.stringify(r));
});
test('small ready backlog is visible; missed latency budget degrades health',()=>{
 const early=assessQueueHealth(patch('connectors',{ready:6n,oldestReadyAgeMs:BigInt(DEFAULT_QUEUE_LAG_MS-1)}),enabled,now);
 assert.equal(early.state,'backlog');assert.equal(early.ok,true);
 const late=assessQueueHealth(patch('connectors',{ready:1n,oldestReadyAgeMs:BigInt(DEFAULT_QUEUE_LAG_MS)}),enabled,now);
 assert.equal(late.ok,false);assert.deepEqual(late.queues[1].issues,['QUEUE_LATENCY_BREACH']);
});
test('expired leases and dead letters cannot be hidden by an empty ready queue',()=>{
 const early=assessQueueHealth(patch('automations',{expired:1n,oldestExpiredAgeMs:100n}),enabled,now);
 assert.equal(early.state,'backlog');
 const stuck=assessQueueHealth(patch('automations',{expired:1n,oldestExpiredAgeMs:BigInt(EXPIRED_LEASE_GRACE_MS)}),enabled,now);
 assert.equal(stuck.state,'degraded');assert.deepEqual(stuck.queues[2].issues,['LEASE_RECOVERY_OVERDUE']);
 const dead=assessQueueHealth(patch('deliveries',{dead:2n}),enabled,now);
 assert.equal(dead.ok,false);assert.deepEqual(dead.queues[3].issues,['DEAD_LETTERS']);
});
test('disabled queues are explicit and all inactive is not a healthy service',()=>{
 const r=assessQueueHealth(patch('deliveries',{dead:3n}),{...enabled,deliveries:false},now);
 assert.equal(r.queues[3].state,'disabled');assert.equal(r.queues[3].dead,3);
 assert.equal(assessQueueHealth(empty(),Object.fromEntries(queueKinds.map(k=>[k,false])),now).ok,false);
});
test('malformed, duplicate, negative and unsafe observations fail closed',()=>{
 for(const rows of [empty().slice(1),[...empty().slice(1),empty()[1]],patch('sources',{ready:-1}),patch('sources',{ready:'2'}),patch('sources',{ready:BigInt(Number.MAX_SAFE_INTEGER)+1n}),patch('sources',{oldestReadyAgeMs:1})])
  assert.throws(()=>assessQueueHealth(rows,enabled,now));
 assert.throws(()=>assessQueueHealth(empty(),{},now));
});
