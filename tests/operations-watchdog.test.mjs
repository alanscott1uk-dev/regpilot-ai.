import test from 'node:test';
import assert from 'node:assert/strict';
import {queueKinds,assessQueueHealth} from '../lib/server/queue-health.mjs';
import {assessOperationsResponse,probeOperationsHealth} from '../scripts/check-operations-health.mjs';
const now=Date.parse('2026-12-05T12:00:00.000Z');
const rows=()=>queueKinds.map(kind=>({kind,ready:0,scheduled:0,running:0,expired:0,dead:0,oldestReadyAgeMs:0,oldestExpiredAgeMs:0}));
const enabled=Object.fromEntries(queueKinds.map(kind=>[kind,true]));
const report=()=>assessQueueHealth(rows(),enabled,new Date(now));
test('requires fresh observations, approved thresholds and expected active queues',()=>{
 assert.equal(assessOperationsResponse(200,report(),['sources','connectors'],now).ok,true);
 const stale={...report(),observedAt:new Date(now-120001).toISOString()};
 assert.ok(assessOperationsResponse(200,stale,['sources'],now).issues.includes('STALE_OBSERVATION'));
 assert.ok(assessOperationsResponse(200,{...report(),maxLagMs:9999999},['sources'],now).issues.includes('THRESHOLD_MISMATCH'));
 const disabled=assessQueueHealth(rows(),{...enabled,connectors:false},new Date(now));
 assert.ok(assessOperationsResponse(200,disabled,['connectors'],now).issues.includes('CONNECTORS_DISABLED'));
});
test('a claimed green response cannot conceal dead letters, invalid rows or a bad status',()=>{
 const bad=report();bad.queues[2].dead=1;
 const observed=assessOperationsResponse(200,bad,['sources'],now);
 assert.equal(observed.ok,false);assert.ok(observed.issues.includes('AUTOMATIONS_DEAD_LETTERS'));assert.ok(observed.issues.includes('INCONSISTENT_OBSERVATION'));
 assert.equal(assessOperationsResponse(200,{...report(),queues:[]},['sources'],now).ok,false);
 assert.equal(assessOperationsResponse(503,report(),['sources'],now).ok,false);
 assert.throws(()=>assessOperationsResponse(200,report(),[],now));
});
test('authenticated probe only sends read-only GET to configured HTTPS path and never returns raw errors',async()=>{
 const secret='a'.repeat(32),config={url:'https://ops.example.invalid/api/internal/operations-health',secret,expected:['sources']};
 const result=await probeOperationsHealth(config,async(url,init)=>{
  assert.equal(url,config.url);assert.equal(init.method,'GET');assert.equal(init.redirect,'error');assert.equal(init.headers.authorization,'Bearer '+secret);
  return Response.json(report());
 },()=>now);
 assert.equal(result.ok,true);assert.doesNotMatch(JSON.stringify(result),new RegExp(secret));
 const bad=await probeOperationsHealth(config,async()=>{throw Error('private '+secret)},()=>now);
 assert.deepEqual(bad.issues,['PROBE_FAILED']);assert.doesNotMatch(JSON.stringify(bad),new RegExp(secret));
 await assert.rejects(()=>probeOperationsHealth({...config,url:'http://ops.example.invalid/api/internal/operations-health'}));
 await assert.rejects(()=>probeOperationsHealth({...config,url:config.url+'?token=1'}));
 const huge=await probeOperationsHealth(config,async()=>new Response('x'.repeat(16385)),()=>now);
 assert.equal(huge.ok,false);assert.ok(huge.issues.includes('INVALID_BODY'));
});
