import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {db} from '../lib/server/db';
import type {AuthorizedContext} from '../lib/server/authorization';
import {searchWorkspaceRecords} from '../lib/server/workspace-record-search';
import {qualityInspectionText} from '../lib/quality-inspection';
import {saveConnector,verifyConnectorNow} from '../lib/server/connector-service';
import {records,token} from './helpers/operational-record-fixtures';
import {saveStockReconciliation,changeQualityHandover,createQualityCase,investigateQualityCase,addQualityAction,prepareQualityEffectiveness,decideQualityEffectiveness,reopenQualityCase,qualityWorkspace,exportQualityCase} from '../lib/server/capa-service';
import {createEvidence,reviewEvidence} from '../lib/server/evidence-service';
import {workCompletion,completeWork} from '../lib/server/work-completion-service';
import {workTask} from '../lib/server/work-hub-service';
import type {EvidenceObjectStore} from '../lib/server/evidence-storage';
import {fixturePdf} from './helpers/pdf-fixture.mjs';

const date=(days=0)=>new Date(Date.now()+days*86400000).toISOString().slice(0,10);
const notes='The fictional observation was independently checked against the recorded cause, action and measurable effectiveness criteria.';
const status=(expected:number)=>(error:unknown)=>!!error&&typeof error==='object'&&'status' in error&&error.status===expected;
async function setup(){
 const suffix=randomUUID(),users=await Promise.all(['owner','reviewer','editor','uploader','viewer','foreign'].map(name=>db.user.create({data:{externalId:name+suffix,email:name+suffix+'@example.invalid'}}))),orgs=await Promise.all(['A','B'].map(name=>db.organization.create({data:{name:'Fictional quality '+name+suffix}})));
 const owner:AuthorizedContext={organizationId:orgs[0].id,userId:users[0].id,role:'OWNER'},reviewer:AuthorizedContext={...owner,userId:users[1].id,role:'ADMIN'},editor:AuthorizedContext={...owner,userId:users[2].id,role:'EDITOR'},uploader:AuthorizedContext={...owner,userId:users[3].id,role:'ADMIN'},viewer:AuthorizedContext={...owner,userId:users[4].id,role:'VIEWER'},foreign:AuthorizedContext={organizationId:orgs[1].id,userId:users[5].id,role:'OWNER'};
 await db.membership.createMany({data:[owner,reviewer,editor,uploader,viewer,foreign]});const previous=process.env.REGPILOT_AI_ALLOWED_EMAILS;process.env.REGPILOT_AI_ALLOWED_EMAILS=users.map(user=>user.email).join(',');
 const objects=new Map<string,Uint8Array>(),storage:EvidenceObjectStore={async put(key,bytes){objects.set(key,Uint8Array.from(bytes));},async get(key){const bytes=objects.get(key);if(!bytes)throw new Error('Missing fictional quality proof');return Uint8Array.from(bytes);},async remove(key){objects.delete(key);}};
 const clean=async()=>{if(previous===undefined)delete process.env.REGPILOT_AI_ALLOWED_EMAILS;else process.env.REGPILOT_AI_ALLOWED_EMAILS=previous;for(const model of [db.qualityOperation,db.qualityEffectiveness,db.qualityAction,db.qualityCase,db.automationEvent,db.auditEvent,db.evidence,db.obligation,db.connectorRun,db.evidenceConnector,db.managedControl,db.programmeImport,db.membership] as any[])await model.deleteMany({where:{organizationId:{in:orgs.map(org=>org.id)}}});await db.organization.deleteMany({where:{id:{in:orgs.map(org=>org.id)}}});await db.user.deleteMany({where:{id:{in:users.map(user=>user.id)}}});};
 return {owner,reviewer,editor,uploader,viewer,foreign,objects,storage,clean};
}
type Fixture=Awaited<ReturnType<typeof setup>>;
const fields=(ownerId:string)=>({requestKey:randomUUID(),title:'Fictional temperature excursion',kind:'DEVIATION',classification:'MAJOR',description:'The fictional controlled sample handling process recorded an excursion outside its specified range.',impact:'The affected fictional samples are segregated while their handling impact is assessed.',containment:'Pause the affected fictional process and quarantine its samples pending an investigation.',occurredAt:date(),ownerId});
const investigation=(version:number,ownerId:string,days=0)=>({requestKey:randomUUID(),version,ownerId,containment:'The fictional material remains segregated until the qualified reviewer records its disposition.',investigationNotes:'The fictional investigation compared the sequence, instrument record and operator steps to identify the failed handling control.',rootCause:'A missing handover check allowed an incorrect temperature setting to remain undetected.',effectivenessCriteria:'Observe the revised handover control and confirm zero missed checks in the defined representative observation sample.',effectivenessDueAt:date(days)});
const actionInput=(version:number,ownerId:string)=>({requestKey:randomUUID(),version,kind:'CORRECTIVE',purpose:'Revise the fictional handover control and verify the documented temperature check before the next controlled use.',title:'Validate the revised fictional handover',ownerId,dueDate:date(7)});
const assessment=(version:number,evidenceIds:string[])=>({requestKey:randomUUID(),version,observedAt:date(),notes:'The fictional observation checked the recorded sample against the measurable plan and found the revised control applied consistently.',evidenceIds,confirm:true});
const decision=(version:number,caseVersion:number,value='PASSED')=>({requestKey:randomUUID(),version,caseVersion,decision:value,notes,confirm:true});
const recurrence=(version:number)=>({requestKey:randomUUID(),version,reason:'RECURRENCE',notes:'A further fictional excursion was observed after the original corrective work, requiring a new root-cause investigation.',occurredAt:date(),impact:'The new fictional sample population is held pending the repeated excursion investigation.',containment:'Segregate the newly affected fictional samples and suspend the repeated handling operation.'});
async function approvedFile(f:Fixture,taskId:string,author=f.editor){const file=await createEvidence(author,taskId,'fictional-quality-record.pdf',fixturePdf([['FICTIONAL QUALITY RECORD','A fictional representative observation recorded the revised control and the outcome of the sample checks.']]),{storage:f.storage,scan:async()=>({status:'CLEAN',engine:'fictional-test'})});await reviewEvidence(f.reviewer,file.id,{decision:'APPROVED',version:1,notes},f.storage);return file;}
async function complete(f:Fixture,taskId:string){const ready=await workCompletion(f.editor,taskId);assert.equal(ready.ready,true);return completeWork(f.editor,taskId,{token:ready.token!,evidenceIds:ready.evidence.map(file=>file.id),notes,confirm:true},{storage:f.storage});}
async function readyCase(f:Fixture,days=0){const created=await createQualityCase(f.editor,fields(f.editor.userId)),investigated=await investigateQualityCase(f.editor,created.id,investigation(created.version,f.editor.userId,days)),action=await addQualityAction(f.editor,created.id,actionInput(investigated.version,f.editor.userId)),file=await approvedFile(f,action.taskId!);await complete(f,action.taskId!);return {created,investigated,action,file};}
after(async()=>{await db.$disconnect();});

test('quality cases and owned actions enforce current membership, versions, exact operation replay and company constraints',async()=>{
 const f=await setup();try{
  const input=fields(f.editor.userId);await assert.rejects(()=>createQualityCase(f.viewer,input),status(403));await assert.rejects(()=>createQualityCase(f.editor,{...input,ownerId:f.foreign.userId}),status(409));
  const concurrent=await Promise.all([createQualityCase(f.editor,input),createQualityCase(f.editor,input)]),created=concurrent[0];assert.equal(new Set(concurrent.map(row=>row.id)).size,1);assert.equal(concurrent.filter(row=>!row.reused).length,1);
  await assert.rejects(()=>createQualityCase(f.editor,{...input,title:'Different case with identical operation identity'}),status(409));await assert.rejects(()=>qualityWorkspace(f.foreign,{caseId:created.id}),status(404));
  const recovered=await qualityWorkspace(f.editor,{requestKey:input.requestKey});assert.equal(recovered.operationLookup?.receipt?.caseId,created.id);assert.equal(recovered.operationLookup?.action,'CREATE');assert.equal(recovered.selected?.case.id,created.id);await assert.rejects(()=>qualityWorkspace(f.owner,{requestKey:input.requestKey}),status(403));
  const first=investigation(created.version,f.editor.userId),second={...first,requestKey:randomUUID(),rootCause:'A distinct root-cause conclusion would require another versioned review of the case.'};const edits=await Promise.allSettled([investigateQualityCase(f.editor,created.id,first),investigateQualityCase(f.editor,created.id,second)]);assert.equal(edits.filter(value=>value.status==='fulfilled').length,1);assert.equal(edits.filter(value=>value.status==='rejected'&&status(409)(value.reason)).length,1);
  const saved=await db.qualityCase.findUniqueOrThrow({where:{id:created.id}}),action=await addQualityAction(f.editor,created.id,actionInput(saved.version,f.editor.userId));assert.ok(action.taskId);const task=await db.obligation.findUniqueOrThrow({where:{id:action.taskId}});assert.equal(task.status,'OPEN');assert.equal(task.assigneeId,f.editor.userId);assert.equal(task.category,'Quality corrective');
  const foreignTask=await db.obligation.create({data:{organizationId:f.foreign.organizationId,title:'Foreign work',category:'Fixture',ownerName:'Foreign',assigneeId:f.foreign.userId,dueDate:new Date(date())}});
  await assert.rejects(()=>addQualityAction(f.editor,created.id,{requestKey:randomUUID(),version:action.caseVersion,kind:'CORRECTIVE',purpose:notes,taskId:foreignTask.id}),status(404));
  await assert.rejects(()=>db.qualityAction.create({data:{organizationId:f.foreign.organizationId,caseId:created.id,cycle:1,obligationId:foreignTask.id,requestKey:randomUUID(),kind:'CORRECTIVE',purpose:notes,createdById:f.foreign.userId}}),/foreign key/i);
  const workspace=await qualityWorkspace(f.viewer,{caseId:created.id});assert.equal(workspace.selected?.canEdit,false);assert.equal(new URL(workspace.selected!.case.href,'https://example.invalid').searchParams.get('caseId'),created.id);assert.match(workspace.selected!.blockers.join(' '),/Complete this action/);
  const taskDetail=await workTask(f.viewer,action.taskId!),reverse=taskDetail.relatedQualityCases[0];assert.equal(reverse.id,created.id);assert.equal(reverse.actionCycle,1);assert.equal(reverse.currentCycle,1);assert.equal(reverse.actionKind,'CORRECTIVE');assert.equal(taskDetail.relatedQualityCasesLimited,false);assert.equal(new URL(reverse.href,'https://example.invalid').searchParams.get('caseId'),created.id);assert.equal(new URL(reverse.href,'https://example.invalid').searchParams.get('organizationId'),f.viewer.organizationId);assert.deepEqual(Object.keys(reverse).sort(),['actionCycle','actionId','actionKind','currentCycle','href','id','status','title']);assert.deepEqual((await workTask(f.foreign,foreignTask.id)).relatedQualityCases,[]);
  await db.membership.update({where:{organizationId_userId:{organizationId:f.editor.organizationId,userId:f.editor.userId}},data:{role:'VIEWER'}});await assert.rejects(()=>createQualityCase(f.editor,input),status(403));await assert.rejects(()=>qualityWorkspace(f.editor,{requestKey:input.requestKey}),status(403));
 }finally{await f.clean();}
});
test('closure needs actual action proof, verified bytes, the planned observation and an independent decision',async()=>{
 const f=await setup();try{
  const created=await createQualityCase(f.editor,fields(f.editor.userId)),investigated=await investigateQualityCase(f.editor,created.id,investigation(created.version,f.editor.userId)),action=await addQualityAction(f.editor,created.id,actionInput(investigated.version,f.editor.userId)),file=await approvedFile(f,action.taskId!),input=assessment(action.caseVersion,[file.id]);
  await assert.rejects(()=>prepareQualityEffectiveness(f.editor,created.id,input,{storage:f.storage}),status(409));await db.obligation.update({where:{id:action.taskId},data:{status:'COMPLETE',completedAt:new Date()}});await assert.rejects(()=>prepareQualityEffectiveness(f.editor,created.id,input,{storage:f.storage}),status(409),'COMPLETE without a receipt cannot close a CAPA');await db.obligation.update({where:{id:action.taskId},data:{status:'OPEN',completedAt:null}});await complete(f,action.taskId!);
  const stored=await db.evidence.findUniqueOrThrow({where:{id:file.id}}),bytes=f.objects.get(stored.storageKey)!;f.objects.set(stored.storageKey,new Uint8Array([0,1,2]));await assert.rejects(()=>prepareQualityEffectiveness(f.editor,created.id,input,{storage:f.storage}),status(409));assert.equal(await db.qualityEffectiveness.count({where:{caseId:created.id}}),0);f.objects.set(stored.storageKey,bytes);
  const prepared=await prepareQualityEffectiveness(f.editor,created.id,input,{storage:f.storage});assert.equal((await prepareQualityEffectiveness(f.editor,created.id,input,{storage:f.storage})).reused,true);const prepareRecovery=await qualityWorkspace(f.editor,{requestKey:input.requestKey});assert.equal(prepareRecovery.operationLookup?.receipt?.id,prepared.id);
  await assert.rejects(()=>decideQualityEffectiveness(f.editor,prepared.id,decision(prepared.version,prepared.caseVersion),{storage:f.storage}),status(403));await assert.rejects(()=>decideQualityEffectiveness(f.foreign,prepared.id,decision(prepared.version,prepared.caseVersion),{storage:f.storage}),status(404));
  const decide=decision(prepared.version,prepared.caseVersion);f.objects.set(stored.storageKey,new Uint8Array([9,8,7]));await assert.rejects(()=>decideQualityEffectiveness(f.reviewer,prepared.id,decide,{storage:f.storage}),status(409));f.objects.set(stored.storageKey,bytes);
  const passed=await decideQualityEffectiveness(f.reviewer,prepared.id,decide,{storage:f.storage});assert.equal(passed.status,'PASSED');assert.equal((await decideQualityEffectiveness(f.reviewer,prepared.id,decide,{storage:f.storage})).reused,true);assert.equal((await qualityWorkspace(f.reviewer,{requestKey:decide.requestKey})).operationLookup?.receipt?.status,'PASSED');
  const workspace=await qualityWorkspace(f.viewer,{caseId:created.id});assert.equal(workspace.selected?.case.status,'CLOSED');assert.equal(workspace.selected?.closureCurrent,true);assert.equal(workspace.summary.closed,1);assert.equal(workspace.selected?.actions[0].completion.current,true);assert.equal(workspace.summary.due,0);
  const exported=await exportQualityCase(f.viewer,created.id);assert.equal(exported.format,'regpilot-quality-case');assert.ok(exported.history?.some(item=>item.action==='quality.effectiveness_decided'));assert.doesNotMatch(JSON.stringify(exported),/storageKey|evidenceManifest|contextHash|proposalHash/);
  const history=await db.qualityEffectiveness.findUniqueOrThrow({where:{id:prepared.id}});await db.evidence.update({where:{id:file.id},data:{reviewVersion:{increment:1}}});const stale=await qualityWorkspace(f.viewer,{caseId:created.id});assert.equal(stale.selected?.closureCurrent,false);assert.equal(stale.selected?.reviews[0].status,'PASSED');assert.deepEqual(await db.qualityEffectiveness.findUniqueOrThrow({where:{id:prepared.id}}),history);
  await db.evidence.update({where:{id:file.id},data:{reviewVersion:stored.reviewVersion}});assert.equal((await qualityWorkspace(f.viewer,{caseId:created.id})).selected?.closureCurrent,true);await db.membership.update({where:{organizationId_userId:{organizationId:f.reviewer.organizationId,userId:f.reviewer.userId}},data:{role:'VIEWER'}});assert.equal((await qualityWorkspace(f.owner,{caseId:created.id})).selected?.closureCurrent,false);
 }finally{await f.clean();}
});
test('early success is blocked while failed effectiveness starts a fresh cycle and preserves attributed history',async()=>{
 const f=await setup();try{
  const {created,action,file}=await readyCase(f,7),prepared=await prepareQualityEffectiveness(f.editor,created.id,assessment(action.caseVersion,[file.id]),{storage:f.storage});
  await assert.rejects(()=>decideQualityEffectiveness(f.reviewer,prepared.id,decision(prepared.version,prepared.caseVersion),{storage:f.storage}),status(409));
  const input=decision(prepared.version,prepared.caseVersion,'FAILED'),failed=await decideQualityEffectiveness(f.reviewer,prepared.id,input,{storage:f.storage});assert.equal(failed.cycle,2);assert.equal((await decideQualityEffectiveness(f.reviewer,prepared.id,input,{storage:f.storage})).reused,true);
  const workspace=await qualityWorkspace(f.editor,{caseId:created.id});assert.equal(workspace.selected?.case.status,'REOPENED');assert.equal(workspace.selected?.case.rootCause,'');assert.equal(workspace.selected?.case.effectivenessDueAt,null);assert.equal(workspace.selected?.actions.length,0);assert.equal(workspace.selected?.previousActions.length,1);assert.equal(workspace.selected?.reviews[0].status,'FAILED');assert.equal(workspace.selected?.reviews[0].reviewerId,f.reviewer.userId);assert.equal(workspace.selected?.reviews[0].cycle,1);assert.equal(workspace.selected?.closureCurrent,false);
  await assert.rejects(()=>prepareQualityEffectiveness(f.editor,created.id,assessment(failed.caseVersion,[file.id]),{storage:f.storage}),status(409));
  const prior=await db.qualityEffectiveness.findUniqueOrThrow({where:{id:prepared.id}}),reopened=await reopenQualityCase(f.owner,created.id,recurrence(failed.caseVersion));assert.equal(reopened.cycle,3);const after=await qualityWorkspace(f.viewer,{caseId:created.id});assert.equal(after.selected?.case.recurrenceCount,1);assert.equal(after.summary.recurrences,1);assert.deepEqual(await db.qualityEffectiveness.findUniqueOrThrow({where:{id:prepared.id}}),prior);
 }finally{await f.clean();}
});
test('closed-case recurrence invalidates reliance without rewriting its passed decision or task evidence',async()=>{
 const f=await setup();try{
  const {created,action,file}=await readyCase(f),prepared=await prepareQualityEffectiveness(f.editor,created.id,assessment(action.caseVersion,[file.id]),{storage:f.storage}),passed=await decideQualityEffectiveness(f.reviewer,prepared.id,decision(prepared.version,prepared.caseVersion),{storage:f.storage}),prior=await db.qualityEffectiveness.findUniqueOrThrow({where:{id:prepared.id}}),task=await db.obligation.findUniqueOrThrow({where:{id:action.taskId}}),input=recurrence(passed.caseVersion);
  await assert.rejects(()=>reopenQualityCase(f.editor,created.id,input),status(403));const reopened=await reopenQualityCase(f.owner,created.id,input);assert.equal(reopened.status,'REOPENED');assert.equal((await reopenQualityCase(f.owner,created.id,input)).reused,true);assert.equal((await qualityWorkspace(f.owner,{requestKey:input.requestKey})).operationLookup?.receipt?.cycle,2);
  const current=await qualityWorkspace(f.viewer,{caseId:created.id});assert.equal(current.selected?.closureCurrent,false);assert.equal(current.selected?.case.cycle,2);assert.equal(current.selected?.case.recurrenceCount,1);assert.equal(current.selected?.reviews[0].current,false);assert.equal(current.selected?.reviews[0].status,'PASSED');assert.deepEqual(await db.qualityEffectiveness.findUniqueOrThrow({where:{id:prepared.id}}),prior);assert.deepEqual(await db.obligation.findUniqueOrThrow({where:{id:action.taskId}}),task);
  const reverse=(await workTask(f.viewer,action.taskId!)).relatedQualityCases[0];assert.equal(reverse.actionCycle,1);assert.equal(reverse.currentCycle,2);assert.equal(reverse.status,'REOPENED');
  const history=(await exportQualityCase(f.viewer,created.id)).history!;assert.deepEqual(history.map(item=>item.action),['quality.created','quality.investigated','quality.action_added','quality.effectiveness_prepared','quality.effectiveness_decided','quality.reopened']);
 }finally{await f.clean();}
});
test('all relied-on uploaders are excluded from closure and role changes stale a pending assessment',async()=>{
 const f=await setup();try{
  const created=await createQualityCase(f.editor,fields(f.editor.userId)),investigated=await investigateQualityCase(f.editor,created.id,investigation(created.version,f.editor.userId)),action=await addQualityAction(f.editor,created.id,actionInput(investigated.version,f.editor.userId)),file=await approvedFile(f,action.taskId!,f.uploader);await complete(f,action.taskId!);
  const prepared=await prepareQualityEffectiveness(f.editor,created.id,assessment(action.caseVersion,[file.id]),{storage:f.storage});await assert.rejects(()=>decideQualityEffectiveness(f.uploader,prepared.id,decision(prepared.version,prepared.caseVersion),{storage:f.storage}),status(403));
  await db.membership.update({where:{organizationId_userId:{organizationId:f.editor.organizationId,userId:f.editor.userId}},data:{role:'ADMIN'}});assert.equal((await qualityWorkspace(f.reviewer,{caseId:created.id})).selected?.latestReview?.current,false);await assert.rejects(()=>decideQualityEffectiveness(f.reviewer,prepared.id,decision(prepared.version,prepared.caseVersion),{storage:f.storage}),status(409));
 }finally{await f.clean();}
});

test('a temperature excursion retains accountability until the named recipient accepts the outstanding checks',async()=>{
 const f=await setup();
 try{
  const created=await createQualityCase(f.editor,fields(f.editor.userId));
  const send={action:'OFFER_HANDOVER',requestKey:randomUUID(),version:created.version,recipientId:f.owner.userId,notes:'Check the logger trace and the affected delivery before deciding stock disposition.'};
  const accept={action:'ACCEPT_HANDOVER',requestKey:randomUUID(),version:created.version+1,notes:'Delivery and logger evidence received. Stock remains segregated pending assessment.'};
  await assert.rejects(()=>changeQualityHandover(f.editor,created.id,{...send,recipientId:f.foreign.userId}),status(409));
  await assert.rejects(()=>changeQualityHandover(f.editor,created.id,{...send,recipientId:f.editor.userId}),status(409));
  await changeQualityHandover(f.editor,created.id,send);
  assert.equal((await changeQualityHandover(f.editor,created.id,send)).reused,true);
  const inbox=await qualityWorkspace(f.owner,{status:'handover'});
  assert.deepEqual(inbox.items.map(row=>row.id),[created.id]);
  assert.equal((await qualityWorkspace(f.foreign,{status:'handover'})).total,0);
  const research=(org:string,asset:string)=>db.$transaction(tx=>searchWorkspaceRecords(tx,org,'handover logger',asset));
  const matches=await research(f.owner.organizationId,'affected delivery');
  assert.ok(matches.some(hit=>hit.kind==='Pending handover'&&hit.id===created.id&&hit.href.includes(created.id)));
  assert.ok(!(await research(f.owner.organizationId,'Other warehouse')).some(hit=>hit.id===created.id));
  assert.ok(!(await research(f.foreign.organizationId,'')).some(hit=>hit.id===created.id));
  const pending=(await qualityWorkspace(f.viewer,{caseId:created.id})).selected!;
  assert.equal(pending.case.ownerId,f.editor.userId);
  assert.ok(pending.blockers.some(message=>message.includes('outstanding case handover')));
  await assert.rejects(()=>changeQualityHandover(f.reviewer,created.id,accept),status(403));
  await assert.rejects(()=>changeQualityHandover(f.foreign,created.id,accept),status(404));
  await assert.rejects(()=>investigateQualityCase(f.editor,created.id,investigation(accept.version,f.reviewer.userId)),status(409));
  const competing=await Promise.allSettled([changeQualityHandover(f.owner,created.id,accept),changeQualityHandover(f.owner,created.id,{...accept,requestKey:randomUUID(),notes:'Second attempt at accepting this handover.'})]);
  assert.equal(competing.filter(outcome=>outcome.status==='fulfilled').length,1);
  assert.equal((await qualityWorkspace(f.owner,{status:'handover'})).total,0);
  const report=await exportQualityCase(f.viewer,created.id);
  assert.equal(report.case?.ownerId,f.owner.userId);
  assert.equal(report.case?.handoverRecipientId,null);
  const rendered=qualityInspectionText(report);
  assert.ok(rendered.includes(send.notes));
  assert.ok(rendered.includes('quality.handover_accepted · Actor '+f.owner.userId));
  const repeat=await changeQualityHandover(f.owner,created.id,{...send,requestKey:randomUUID(),version:report.case!.version,recipientId:f.editor.userId});
  const cancel={action:'CANCEL_HANDOVER',version:repeat.version,requestKey:randomUUID(),notes:'Recipient is off shift. The current owner will retain the case.'};
  await changeQualityHandover(f.owner,created.id,cancel);
  assert.equal((await changeQualityHandover(f.owner,created.id,cancel)).reused,true);
  const withdrawn=await exportQualityCase(f.owner,created.id);
  assert.equal(withdrawn.case?.ownerId,f.owner.userId);
  assert.ok(qualityInspectionText(withdrawn).includes(cancel.notes));
 }finally{await f.clean();}
});

test('transferring a case back preserves the receiving owner’s involvement in independent review',async()=>{
 const f=await setup();
 try{
  const {created,action,file}=await readyCase(f);
  let version=action.caseVersion;
  for(const [sender,recipient] of [[f.editor,f.reviewer],[f.reviewer,f.editor]]){
   const sent=await changeQualityHandover(sender,created.id,{action:'OFFER_HANDOVER',version,requestKey:randomUUID(),recipientId:recipient.userId,notes:'Confirm the outstanding logger checks for this incident.'});
   const accepted=await changeQualityHandover(recipient,created.id,{action:'ACCEPT_HANDOVER',version:sent.version,requestKey:randomUUID(),notes:'Confirmed receipt of the case and its outstanding checks.'});
   version=accepted.version;
  }
  const prepared=await prepareQualityEffectiveness(f.editor,created.id,assessment(version,[file.id]),{storage:f.storage});
  const view=await qualityWorkspace(f.reviewer,{caseId:created.id});
  assert.equal(view.selected?.canReview,false);
  await assert.rejects(()=>decideQualityEffectiveness(f.reviewer,prepared.id,decision(prepared.version,prepared.caseVersion),{storage:f.storage}),status(403));
  const closure=await decideQualityEffectiveness(f.owner,prepared.id,decision(prepared.version,prepared.caseVersion),{storage:f.storage});
  assert.equal(closure.status,'PASSED');
 }finally{await f.clean();}
});

test('independent controlled-stock review retains discrepancies and every recount in the case export',async()=>{
 const f=await setup();
 try{
  const created=await createQualityCase(f.editor,fields(f.editor.userId));
  const action=await addQualityAction(f.editor,created.id,actionInput(created.version,f.editor.userId));
  async function source(label:string){
   const file=await createEvidence(f.editor,action.taskId!,'stock-'+label+'.pdf',fixturePdf([['Fictional stock evidence',label]]),
    {storage:f.storage,scan:async()=>({status:'CLEAN',engine:'fixture'})});
   await reviewEvidence(f.reviewer,file.id,{decision:'APPROVED',version:1,notes},f.storage);
   return file.id;
  }
  const registerId=await source('register'),countId=await source('physical count');
  const count={site:'Fixture site',product:'Fixture packs',batch:'LOT-1',unit:'packs',opening:'10',physical:'7',
   openedAt:'2025-06-01T08:00:00.000Z',countedAt:'2025-06-01T10:00:00.000Z',registerId,countId,
   movements:[{reference:'Register line 12',direction:'OUT',quantity:'2',at:'2025-06-01T09:00:00.000Z'}],notes:'Compared receipts, movements and the physical count.'};
  const input={count,version:action.version,requestKey:randomUUID()};
  const save=(who:AuthorizedContext,command:'RECORD_STOCK'|'REVIEW_STOCK',body:unknown)=>saveStockReconciliation(who,created.id,command,body,f.storage);
  await assert.rejects(()=>save(f.viewer,'RECORD_STOCK',input),status(403));
  await assert.rejects(()=>save(f.foreign,'RECORD_STOCK',input),status(404));
  const first=await save(f.owner,'RECORD_STOCK',input);
  assert.equal((await save(f.owner,'RECORD_STOCK',input)).reused,true);
  await assert.rejects(()=>save(f.owner,'RECORD_STOCK',{...input,count:{...count,physical:'8'}}),status(409));
  const review={requestKey:randomUUID(),version:first.version,review:{countKey:input.requestKey,decision:'VERIFIED',notes:'Both source records confirm the missing pack.'}};
  await assert.rejects(()=>save(f.owner,'REVIEW_STOCK',review),status(403));
  const stored=await db.evidence.findUniqueOrThrow({where:{id:countId}}),bytes=f.objects.get(stored.storageKey)!;
  f.objects.set(stored.storageKey,new Uint8Array([9,1,9]));
  await assert.rejects(()=>save(f.reviewer,'REVIEW_STOCK',review),status(409));
  f.objects.set(stored.storageKey,bytes);
  const reviewed=await save(f.reviewer,'REVIEW_STOCK',review);
  const interim=await exportQualityCase(f.owner,created.id);
  assert.equal(interim.stockRecords?.[0].totals.difference,'-1');
  assert.ok(interim.blockers?.some(message=>message.includes('stock discrepancy')));
  assert.equal((await exportQualityCase(f.viewer,created.id)).stockRecords,null);
  const newCount={...count,countedAt:'2025-06-01T11:00:00.000Z',physical:'8',countId:await source('signed recount'),notes:'The segregated pack was located and included in the new count.'};
  const repeat={requestKey:randomUUID(),version:reviewed.version,count:newCount};
  await assert.rejects(()=>save(f.owner,'RECORD_STOCK',{...repeat,count:{...newCount,batch:'Other'}}),status(409));
  const second=await save(f.owner,'RECORD_STOCK',repeat);
  await save(f.reviewer,'REVIEW_STOCK',{requestKey:randomUUID(),version:second.version,review:{countKey:repeat.requestKey,decision:'VERIFIED',notes:'Verified the later count and the original register.'}});
  const report=await exportQualityCase(f.owner,created.id);
  assert.deepEqual(report.stockRecords?.map(r=>r.totals.difference),['-1','0']);
  assert.ok(!report.blockers?.some(message=>/stock reconciliation|stock discrepancy/i.test(message)));
  const text=qualityInspectionText(report);
  for(const term of ['Register line 12','difference -1 packs','difference 0 packs',f.reviewer.userId,'SHA-256'])assert.ok(text.includes(term));
  await db.evidence.update({where:{id:newCount.countId},data:{reviewVersion:{increment:1}}});
  assert.ok((await exportQualityCase(f.owner,created.id)).blockers?.some(message=>message.includes('stock evidence has changed')));
 }finally{await f.clean();}
});

test('a failed monitored control opens one deviation and requires a fresh same-target recovery and independent effectiveness decision',async()=>{
 const f=await setup(), original=globalThis.fetch;
 const flags={REGPILOT_WORKSPACE_ENABLED:'true',REGPILOT_CONNECTORS_ENABLED:'true',REGPILOT_CONNECTOR_ENCRYPTION_KEY:'dc'.repeat(32),
  SUPABASE_URL:'https://auth.invalid',SUPABASE_PUBLISHABLE_KEY:'fictional',REGPILOT_PAGERDUTY_SERVICE_ENABLED:'true'};
 const old=Object.fromEntries(Object.keys(flags).map(k=>[k,process.env[k]]));
 Object.assign(process.env,flags);
 try{
  const organizationId=f.owner.organizationId,site=records.find(r=>r.provider==='PAGERDUTY_SERVICE')!;
  const programme=await db.programmeImport.create({data:{organizationId,createdById:f.owner.userId,inputHash:organizationId,method:'SEARCH',status:'ACCEPTED',evidenceManifest:[]}});
  const control=await db.managedControl.create({data:{organizationId,importId:programme.id,proposalKey:'alarm',title:'Warehouse alarm routing',description:'Review alarm service health',testProcedure:'Check alarm service status',theme:'quality',ownerId:f.editor.userId,scheduledById:f.owner.userId,intervalDays:7,nextReviewAt:new Date()}});
  const input={provider:site.provider,...site.target,controlId:control.id,version:0,consent:true,enabled:true,intervalHours:1,token};
  const connector=await saveConnector(f.owner,input);
  let body=site.changed, active=token;
  globalThis.fetch=async(url,options)=>{assert.equal(String(url),site.url);return new Headers(options?.headers).get('authorization')==='Token token='+active?Response.json(body):new Response(null,{status:401});};
  assert.equal((await verifyConnectorNow(f.owner,connector.id,connector.version)).outcome,'FOLLOW_UP');
  const failed=await db.connectorRun.findFirstOrThrow({where:{connectorId:connector.id}});
  const monitoring={runId:failed.id,checkId:site.changedCheck};
  const draft={...fields(f.editor.userId),monitoring};
  await assert.rejects(()=>createQualityCase(f.foreign,{...draft,ownerId:f.foreign.userId}),status(404));
  await assert.rejects(()=>createQualityCase(f.editor,{...draft,monitoring:{...monitoring,checkId:'unknown'}}),status(409));
  const [one,two]=await Promise.all([createQualityCase(f.editor,draft),createQualityCase(f.editor,{...draft,requestKey:randomUUID()})]);
  assert.equal(one.caseId,two.caseId);assert.equal([one,two].filter(r=>r.reused).length,1);
  const lookup=await qualityWorkspace(f.editor,{monitorRunId:failed.id,monitorCheckId:site.changedCheck});
  assert.equal(lookup.monitorSelection?.caseId,one.caseId);assert.equal(lookup.monitorSelection?.source.resultHash,failed.resultHash);
  const investigationResult=await investigateQualityCase(f.editor,one.caseId,investigation(one.version,f.editor.userId));
  const followUp=lookup.monitorSelection!.source.taskId;
  assert.ok(followUp,'The source run links its existing corrective work');
  const action=await addQualityAction(f.editor,one.caseId,{requestKey:randomUUID(),version:investigationResult.version,kind:'CORRECTIVE',purpose:'Restore warehouse alarm coverage and confirm its response.',taskId:followUp});
  const file=await approvedFile(f,action.taskId!);
  const blocked=await workCompletion(f.editor,action.taskId!);
  assert.equal(blocked.ready,false);
  assert.ok(blocked.blockers.some(b=>b.code==='MONITOR_FAIL'));
  const sample=async(value:typeof body)=>{
   body=value;
   await db.evidenceConnector.update({where:{id:connector.id},data:{lastSuccessAt:new Date(Date.now()-600000)}});
   return verifyConnectorNow(f.owner,connector.id,connector.version);
  };
  assert.equal((await sample(site.good)).outcome,'OBSERVED');
  await complete(f,action.taskId!);
  const review=await prepareQualityEffectiveness(f.editor,one.caseId,assessment(action.caseVersion,[file.id]),{storage:f.storage});
  const approval=decision(review.version,review.caseVersion);
  // A regression between action sign-off and the separate effectiveness decision still blocks the case.
  assert.equal((await sample(site.changed)).outcome,'FOLLOW_UP');
  await assert.rejects(()=>decideQualityEffectiveness(f.reviewer,review.id,approval,{storage:f.storage}),status(409));
  active=token+'-renewed';body=site.good;
  await db.evidenceConnector.update({where:{id:connector.id},data:{lastSuccessAt:new Date(Date.now()-600000)}});
  assert.equal((await verifyConnectorNow(f.owner,connector.id,connector.version)).observed,false);
  const renewed=await saveConnector(f.owner,{...input,id:connector.id,version:connector.version,token:active});
  await db.evidenceConnector.update({where:{id:connector.id},data:{lastSuccessAt:new Date(Date.now()-600000)}});
  await verifyConnectorNow(f.owner,connector.id,renewed.version);
  const opened=await exportQualityCase(f.viewer,one.caseId);
  assert.equal(opened.monitoring?.latest?.status,'PASS');assert.equal(opened.monitoring?.latest?.fresh,true);
  assert.equal(opened.case?.status,'EFFECTIVENESS_DUE');
  await assert.rejects(()=>decideQualityEffectiveness(f.editor,review.id,approval,{storage:f.storage}),status(403));
  await decideQualityEffectiveness(f.reviewer,review.id,approval,{storage:f.storage});
  const closed=await exportQualityCase(f.viewer,one.caseId);
  assert.equal(closed.closureCurrent,true);assert.match(qualityInspectionText(closed),new RegExp(failed.resultHash));
  assert.match(JSON.stringify(closed.history?.find(item=>item.action==='quality.effectiveness_decided')?.details),new RegExp(opened.monitoring!.latest!.resultHash));
  await db.connectorRun.update({where:{id:failed.id},data:{signalHash:'0'.repeat(64)}});
  await assert.rejects(()=>exportQualityCase(f.viewer,one.caseId),status(409));
 }finally{
  globalThis.fetch=original;for(const [k,v] of Object.entries(old))if(v===undefined)delete process.env[k];else process.env[k]=v;
  await f.clean();
 }
});
