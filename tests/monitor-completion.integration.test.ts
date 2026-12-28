import {workReviewDetail} from '../lib/server/work-review-service';
import {requestConnectorRun} from '../lib/server/connector-service';

import test from 'node:test';
import assert from 'node:assert/strict';
import {assuranceFixture,rejects} from './helpers/assurance-fixture';
import {monitorFixture,monitoringEnv} from './helpers/desk-monitor';
import {createEvidence,reviewEvidence} from '../lib/server/evidence-service';
import {fixturePdf} from './helpers/pdf-fixture.mjs';
import {workCompletion,completeWork} from '../lib/server/work-completion-service';
import {changeObligationStatus} from '../lib/server/obligation-service';
import {workTask} from '../lib/server/work-hub-service';
import {db} from '../lib/server/db';

const notes='The independent reviewer checked the access report and the corrective action.';
async function setup(){
 Object.assign(process.env,monitoringEnv);
 const x=await assuranceFixture();
 const monitor=await monitorFixture(x);
 const id=monitor.task.id;
 const file=await createEvidence(x.ed,id,'proof.pdf',fixturePdf([['Fictional access review']]),
  {storage:x.store,scan:async()=>({status:'CLEAN',engine:'fixture'})});
 await reviewEvidence(x.ad,file.id,{decision:'APPROVED',version:1,notes},x.store);
 const input=(token:string|null)=>({token,evidenceIds:[file.id],notes,confirm:true});
 return {x,...monitor,id,input,ready:()=>workCompletion(x.ed,id)};
}

test('An approved PDF cannot show recovery while the latest check still fails',async()=>{
 const {x,ready,id}=await setup();
 try{
  const view=await ready();
  assert.equal(view.evidence.length,1);
  assert.equal(view.ready,false,'a passing document review cannot override the failed check');
  assert.equal(view.token,null);
  assert.ok(view.blockers.some(b=>b.code==='MONITOR_FAIL'));
  await assert.rejects(changeObligationStatus(x.o,id,'COMPLETE'),rejects(409));
 }finally{await x.cleanup();}
});

test('The owner sees repair guidance. Only administrators can queue a retest and a request cannot count as recovery',async()=>{
 const {x,id,connectorId,config,collect,ready}=await setup();
 try{
  const editor=(await workTask(x.ed,id)).monitor!;
  assert.equal(editor.state,'FAIL');
  assert.equal(editor.failed,1);assert.equal(editor.request,null);
  assert.match(editor.findings[0].nextStep,/unexpected access/);
  assert.ok(!JSON.stringify(editor).includes(config.token));
  assert.equal((await workTask(x.re,id)).monitor,null);
  assert.equal((await workTask(x.st,id)).monitor,null);
  await assert.rejects(workTask(x.out,id),rejects(404));
  const request=(await workTask(x.ad,id)).monitor!.request!;
  assert.equal(request.id,connectorId);
  await assert.rejects(requestConnectorRun(x.ed,connectorId,request.version),rejects(403));
  await assert.rejects(requestConnectorRun(x.ad,connectorId,request.version),rejects(429));
  await db.evidenceConnector.update({where:{id:connectorId},data:{lastSuccessAt:new Date(Date.now()-360000)}});
  await requestConnectorRun(x.ad,connectorId,request.version);
  const queued=(await workTask(x.ad,id)).monitor!;
  assert.equal(queued.state,'PENDING');assert.equal(queued.request,null);
  assert.equal((await ready()).token,null);
  await collect('PASS');
  assert.equal((await workTask(x.ed,id)).monitor?.state,'PASS');
  const view=await ready();
  assert.equal(view.ready,true,JSON.stringify(view.blockers));
  assert.equal(view.task.status,'OPEN');
 }finally{await x.cleanup();}
});

test('Unknown, expired, mismatched, revoked or unverified readings block closure even with approved files',async()=>{
 const {x,id,connectorId,collect,ready}=await setup();
 async function blocked(code:string){
  const view=await ready();
  assert.equal(view.token,null,code);
  assert.ok(view.blockers.some(b=>b.code==='MONITOR_'+code),JSON.stringify(view.blockers));
 }
 try{
  await collect('UNKNOWN');await blocked('UNKNOWN');
  await collect('PASS',{checks:[]});await blocked('UNKNOWN');
  await collect('PASS',{capturedAt:new Date(Date.now()-26*3600000).toISOString()});await blocked('STALE');
  await collect('PASS',{capturedAt:new Date(Date.now()-60000).toISOString()});await blocked('STALE');
  await collect('PASS',{capturedAt:new Date(Date.now()+3600000).toISOString()});await blocked('UNVERIFIED');
  await collect('PASS',{engine:'different'});await blocked('SCOPE');
  const good=await collect('PASS');
  assert.equal((await ready()).ready,true);
  const where={id:connectorId};
  await db.evidenceConnector.update({where,data:{failureCode:'PERMISSION_REVOKED'}});await blocked('ACCESS');
  await db.evidenceConnector.update({where,data:{failureCode:'RATE_LIMITED'}});await blocked('MISSING');
  await db.evidenceConnector.update({where,data:{failureCode:null,eventRevision:1}});await blocked('PENDING');
  await db.evidenceConnector.update({where,data:{eventRevision:0,enabled:false}});await blocked('ACCESS');
  await db.evidenceConnector.update({where,data:{enabled:true,repository:'elsewhere/other'}});await blocked('SCOPE');
  await db.evidenceConnector.update({where,data:{repository:'fictional/example',version:2}});await blocked('UNVERIFIED');
  await db.evidenceConnector.update({where,data:{version:1}});
  await db.connectorRun.update({where:{id:good.id},data:{resultHash:'1'.repeat(64)}});await blocked('UNVERIFIED');
  await collect('PASS');
  await db.auditEvent.deleteMany({where:{organizationId:x.a.id,entityId:id,action:'connector.task_observation'}});
  await blocked('UNVERIFIED');
 }finally{await x.cleanup();}
});

test('A failure during a file download invalidates sign-off. Later regression preserves the exact receipt and surfaces in completed-work review',async()=>{
 const {x,collect,ready,id,input}=await setup();
 try{
  await collect('PASS');
  const attempt=input((await ready()).token);
  let downloaded=false;
  await assert.rejects(completeWork(x.ed,id,attempt,{storage:{...x.store,async get(key){
   const bytes=await x.store.get(key);downloaded=true;await collect('FAIL');return bytes;
  }}}),rejects(409));
  assert.equal(downloaded,true);
  assert.equal((await ready()).task.status,'OPEN');
  const good=await collect('PASS'),accepted=input((await ready()).token);
  await assert.rejects(completeWork(x.ed,id,attempt,{storage:x.store}),rejects(409));
  const result=await completeWork(x.ed,id,accepted,{storage:x.store});
  assert.equal(result.reused,false);
  const receipt=(await ready()).receipt!;
  assert.equal(receipt.monitor?.runId,good.id);assert.equal(receipt.monitor?.resultHash,good.resultHash);
  const review=async()=> (await workReviewDetail(x.ad,id)).item;
  assert.equal((await review()).state,'NO_RECORDED_CHANGES');
  await collect('PASS');assert.equal((await review()).state,'NO_RECORDED_CHANGES');
  await collect('FAIL');
  const item=await review();
  assert.equal(item.state,'NEEDS_REVIEW');assert.ok(item.findings.some(f=>f.code==='MONITOR_FAIL'));
  assert.equal((await completeWork(x.ed,id,accepted,{storage:x.store})).reused,true);
  assert.deepEqual((await ready()).receipt,receipt);
  await collect('PASS');
  await db.connectorRun.update({where:{id:good.id},data:{resultHash:'2'.repeat(64)}});
  assert.ok((await review()).findings.some(f=>f.code==='MONITOR_RECORD_CHANGED'));
 }finally{await x.cleanup();}
});

test('A delayed pass cannot supersede a later failure and a missing newest run never falls back to an older pass',async()=>{
 const {x,collect,ready}=await setup();
 try{
  const old=await collect('PASS');
  await collect('FAIL');
  await collect('PASS',{capturedAt:(old.result as {capturedAt:string}).capturedAt});
  assert.ok((await ready()).blockers.some(b=>b.code==='MONITOR_STALE'));
  await collect('PASS');
  assert.equal((await ready()).ready,true);
  const last=await collect('FAIL');
  await db.connectorRun.delete({where:{id:last.id}});
  assert.ok((await ready()).blockers.some(b=>b.code==='MONITOR_UNVERIFIED'));
 }finally{await x.cleanup();}
});

test('Unlinking a shared control or relying on a reading from before relinking cannot finish its task',async()=>{
 const {x,control,connectorId,collect}=await setup();
 try{
  const {id:ignored,...original}=control;
  const secondary=await db.managedControl.create({data:{...original,proposalKey:'second',title:'Secondary test'}});
  const mapping={organizationId:x.a.id,connectorId,controlId:secondary.id,mappedById:x.o.userId,rationale:'Test that the control needs a current observation after mapping'};
  const link=await db.connectorControlLink.create({data:mapping});
  await collect('FAIL');await collect('PASS');
  const task=await db.obligation.findFirstOrThrow({where:{connectorId,controlId:secondary.id}});
  const state=async()=> (await workTask(x.ed,task.id)).monitor?.state;
  assert.equal(await state(),'PASS');
  await db.connectorControlLink.delete({where:{id:link.id}});
  assert.equal(await state(),'SCOPE');
  await db.connectorControlLink.create({data:mapping});
  assert.equal(await state(),'STALE');
  await collect('PASS');assert.equal(await state(),'PASS');
 }finally{await x.cleanup();}
});
