import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {db} from '../lib/server/db';
import {runAutomationBatch} from '../lib/server/automation-queue';
import {hashValue} from '../lib/regulatory/intelligence';

test('concurrent workers attach each observation once to the right task and workspace',async t=>{
 const url=new URL(process.env.DATABASE_URL!);
 assert.ok(['localhost','127.0.0.1','[::1]'].includes(url.hostname)&&process.env.NODE_ENV!=='production','Use disposable local PostgreSQL');
 Object.assign(process.env,{REGPILOT_WORKSPACE_ENABLED:'true',REGPILOT_CONNECTORS_ENABLED:'true',REGPILOT_CONNECTOR_ENCRYPTION_KEY:'ab'.repeat(32),SUPABASE_URL:'https://example.invalid',SUPABASE_PUBLISHABLE_KEY:'fixture'});
 const tenants=Array.from({length:50},()=>({organizationId:randomUUID(),userId:randomUUID(),programmeId:randomUUID()}));
 const orgs=tenants.map(o=>o.organizationId),where={organizationId:{in:orgs}};
 const rows=tenants.flatMap(o=>Array.from({length:5},()=>({...o,controlId:randomUUID(),connectorId:randomUUID()})));
 const observation={engine:'fixture-1',sourceUrl:'https://github.com/fictional/outbox',capturedAt:new Date().toISOString(),checks:[{id:'protection',label:'Fictional protection',status:'FAIL',observed:'Missing',nextStep:'Investigate'}],limitations:['Synthetic input']};
 const signalHash=hashValue({engine:observation.engine,checks:observation.checks}),resultHash=hashValue(observation);
 const runs=rows.flatMap(r=>Array.from({length:4},()=>({id:randomUUID(),organizationId:r.organizationId,connectorId:r.connectorId,leaseToken:randomUUID(),configVersion:1,result:observation,resultHash,signalHash,outcome:'FOLLOW_UP'})));
 const events=runs.map((r,i)=>({id:randomUUID(),organizationId:r.organizationId,connectorId:r.connectorId,eventKey:hashValue(r.id),kind:'CONNECTOR_OBSERVED',configVersion:1,runId:r.id,fingerprint:signalHash,
  ...(i%20===0?{state:'PROCESSING',leaseToken:randomUUID(),leaseUntil:new Date(0),attempts:1}:{})}));
 const users=tenants.map(o=>({id:o.userId,externalId:o.userId,email:o.userId+'@example.invalid'}));
 process.env.REGPILOT_AI_ALLOWED_EMAILS=users.map(u=>u.email).join(',');
 try{
  assert.equal(await db.automationEvent.count({where:{state:{in:['PENDING','PROCESSING']}}}),0,'Use an isolated test queue');
  await db.user.createMany({data:users});
  await db.organization.createMany({data:tenants.map(o=>({id:o.organizationId,name:'Synthetic '+o.organizationId}))});
  await db.membership.createMany({data:tenants.map(o=>({organizationId:o.organizationId,userId:o.userId,role:'OWNER' as const}))});
  await db.programmeImport.createMany({data:tenants.map(o=>({id:o.programmeId,organizationId:o.organizationId,createdById:o.userId,inputHash:o.organizationId,method:'SEARCH',status:'ACCEPTED',evidenceManifest:[]}))});
  await db.managedControl.createMany({data:rows.map(r=>({id:r.controlId,organizationId:r.organizationId,importId:r.programmeId,proposalKey:r.controlId,title:'Synthetic control',description:'Fixture',testProcedure:'Fixture',theme:'security',ownerId:r.userId,scheduledById:r.userId,intervalDays:30,nextReviewAt:new Date()}))});
  await db.evidenceConnector.createMany({data:rows.map(r=>({id:r.connectorId,organizationId:r.organizationId,controlId:r.controlId,configuredById:r.userId,repository:'fixture/'+r.connectorId,branch:'main',enabled:true}))});
  await db.connectorRun.createMany({data:runs});
  await db.automationEvent.createMany({data:events});
  const start=performance.now(),batches=await Promise.allSettled(Array.from({length:4},()=>runAutomationBatch(512,4,Date.now()+90000)));
  const elapsedMs=Math.round(performance.now()-start);
  const results=batches.map(batch=>{if(batch.status==='rejected')throw batch.reason;return batch.value;});
  assert.equal(results.reduce((n,b)=>n+(b.reclaimed??0),0),50);
  assert.ok(results.every(b=>b.peakInFlight!==undefined&&b.peakInFlight<=4));
  const outcomes=results.flatMap(batch=>batch.outcomes);
  assert.equal(outcomes.length,events.length);assert.ok(outcomes.every(x=>x==='DONE'),JSON.stringify([...new Set(outcomes)]));
  const finished=await db.automationEvent.findMany({where:{...where,state:'DONE',leaseToken:null,leaseUntil:null}});
  assert.equal(finished.length,events.length);
  assert.equal(finished.filter(e=>e.attempts===2).length,tenants.length);
  assert.equal(await db.dispatchLane.count({where:{...where,kind:'AUTOMATION',leaseToken:null,leaseUntil:null}}),tenants.length);
  const tasks=await db.obligation.findMany({where:{...where,status:'OPEN',category:'Automated evidence follow-up'}});
  assert.equal(tasks.length,rows.length);
  const byConnector=new Map(tasks.map(task=>[String(task.connectorId),task]));
  for(const r of rows){
   const task=byConnector.get(r.connectorId);assert.ok(task);
   assert.equal(task.organizationId,r.organizationId);assert.equal(task.controlId,r.controlId);assert.equal(task.assigneeId,r.userId);
  }
  const acks=await db.auditEvent.findMany({where:{...where,action:'automation.done'}});
  assert.deepEqual(acks.map(a=>a.organizationId+a.entityId).sort(),events.map(e=>e.organizationId+e.id).sort());
  const proofs=await db.auditEvent.findMany({where:{...where,action:'connector.task_observation'}});
  assert.deepEqual(proofs.map(a=>a.organizationId+a.entityId+(a.details as {runId:string}).runId).sort(),runs.map(r=>r.organizationId+byConnector.get(r.connectorId)!.id+r.id).sort());
  t.diagnostic('automation effects benchmark '+JSON.stringify({events:events.length,tenants:tenants.length,workerSlots:16,tasks:tasks.length,receipts:proofs.length,acknowledgements:acks.length,elapsedMs,eventsPerSecond:Math.round(events.length*1000/elapsedMs)}));
 }finally{
  await db.auditEvent.deleteMany({where});await db.obligation.deleteMany({where});await db.connectorRun.deleteMany({where});
  await db.evidenceConnector.deleteMany({where});await db.managedControl.deleteMany({where});await db.programmeImport.deleteMany({where});
  await db.membership.deleteMany({where});await db.organization.deleteMany({where:{id:{in:orgs}}});await db.user.deleteMany({where:{id:{in:users.map(u=>u.id)}}});
 }
});
