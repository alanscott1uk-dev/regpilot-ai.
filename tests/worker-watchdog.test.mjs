import test from 'node:test';
import assert from 'node:assert/strict';
import {assessWorkerHealth,probeWorkerHealth} from '../scripts/check-worker-health.mjs';
const now=Date.parse('2026-12-04T12:00:00Z');
const base={ok:true,state:'completed',capacity:1,slots:[{slot:0,state:'completed',lastStartedAt:new Date(now-10*60000).toISOString(),lastSuccessfulAt:new Date(now-9*60000).toISOString()}],
 lastStartedAt:new Date(now-10*60000).toISOString(),lastSuccessfulAt:new Date(now-11*60000).toISOString(),
 staleAfterMinutes:90,attention:{sources:0,connectors:0}};
test('watchdog requires a fresh successful completion for every worker slot',()=>{
 assert.equal(assessWorkerHealth(200,base,now).ok,true);
 assert.ok(assessWorkerHealth(503,{...base,ok:false,state:'attention',attention:{sources:1,connectors:0}},now).issues.includes('SOURCE_ATTENTION'));
 assert.ok(assessWorkerHealth(200,{...base,lastSuccessfulAt:new Date(now-100*60000).toISOString()},now).issues.includes('MISSING_OR_STALE_SUCCESS'));
 assert.ok(assessWorkerHealth(200,{...base,capacity:2},now).issues.includes('INVALID_SLOTS'));
 assert.ok(assessWorkerHealth(200,{...base,slots:[{slot:0,state:'interrupted'}]},now).issues.includes('UNHEALTHY_SLOT'));
 assert.ok(assessWorkerHealth(200,{...base,deliveries:{dead:1}},now).issues.includes('DEAD_DELIVERIES'));
});
test('read-only health check retries transient 503 without treating it as recovery',async()=>{
 let calls=0,waits=0;
 const get=async()=>{calls++;return Response.json(calls===1?{...base,ok:false,state:'attention'}:base,{status:calls===1?503:200});};
 const result=await probeWorkerHealth('https://safe.example.invalid/api/worker/health',get,async()=>{waits++},()=>now);
 assert.equal(result.ok,true);assert.equal(calls,2);assert.equal(waits,1);
 const bad=await probeWorkerHealth('https://safe.example.invalid/api/worker/health',
   async()=>Response.json({...base,ok:false,state:'attention'},{status:503}),async()=>{},()=>now);
 assert.equal(bad.ok,false);assert.ok(bad.issues.includes('HTTP_503'));
 await assert.rejects(()=>probeWorkerHealth('http://insecure.invalid/api/worker/health'));
});

test('another slot cannot conceal stale, missing or invalid worker completion',()=>{
 const two={...base,capacity:2,slots:[base.slots[0],{...base.slots[0],slot:1,state:'running'}]};
 assert.equal(assessWorkerHealth(200,two,now).ok,true);
 for(const bad of [
  {...two,slots:[base.slots[0],base.slots[0]]},
  {...two,slots:[base.slots[0],{...two.slots[1],slot:2}]},
  {...two,slots:[base.slots[0],{...two.slots[1],lastSuccessfulAt:null}]},
  {...two,slots:[base.slots[0],{...two.slots[1],lastSuccessfulAt:new Date(now-91*60000).toISOString()}]},
  {...two,slots:[base.slots[0],{...two.slots[1],lastStartedAt:new Date(now+120000).toISOString()}]},
  {...two,attention:{}},
 ])assert.equal(assessWorkerHealth(200,bad,now).ok,false);
});
