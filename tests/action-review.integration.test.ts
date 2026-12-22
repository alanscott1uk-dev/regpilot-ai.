import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {db} from '../lib/server/db';
import {pendingActions,previewAction,approveAction,actionReceipt,dismissAction,prepareAction} from '../lib/server/action-review';
import {createIntelligenceRun,saveBusinessProfile,decideCandidate,getIntelligenceWorkspace} from '../lib/server/intelligence-service';
import {reviewedFiles} from '../lib/server/reviewed-files';
import {sourceTextHash} from '../lib/regulatory/source-fingerprint.mjs';
import {hashValue} from '../lib/regulatory/intelligence';
import {groundSemanticOutput,SEMANTIC_ENGINE_VERSION} from '../lib/regulatory/semantic';
import {assuranceFixture,future,rejects} from './helpers/assurance-fixture';

async function scenario(fn:(s:Awaited<ReturnType<typeof setup>>)=>Promise<void>){
 const previous=process.env.REGPILOT_AI_ALLOWED_EMAILS;
 const f=await assuranceFixture();
 try{await fn(await setup(f));}finally{
  const where={organizationId:f.a.id};
  await db.controlLink.deleteMany({where});await db.intelligenceDecision.deleteMany({where});await db.intelligenceRun.deleteMany({where});
  await f.cleanup();
  if(previous===undefined)delete process.env.REGPILOT_AI_ALLOWED_EMAILS;
  else process.env.REGPILOT_AI_ALLOWED_EMAILS=previous;
 }
}
async function setup(f:Awaited<ReturnType<typeof assuranceFixture>>){
 const {o,ad,ed,task}=f,scope={organizationId:f.a.id};
 const profile={activities:['controlled-drugs'],jurisdictions:['Scotland']};
 await saveBusinessProfile(o,profile,0);
 const quote='Businesses must review each supplier before placing a new order.';
 const bodyText=quote+' Check the full fictional publication for exclusions and dates.';
 const snapshot=await db.regulatorySnapshot.create({data:{...scope,sourceId:'home-office-domestic',title:'Fictional test source',
  url:'https://www.gov.uk/guidance/controlled-drugs-domestic-licences',bodyText,contentHash:sourceTextHash(bodyText),
  capturedById:o.userId,reviewStatus:'REVIEWED',reviewerId:ad.userId,reviewedAt:new Date()}});
 const run=await createIntelligenceRun(o,snapshot.id);
 const valid=await f.file(),pending=await f.file(false);
 const [file]=await db.$transaction(tx=>reviewedFiles(tx,scope.organizationId,[valid.id]));
 const policy=await db.policy.create({data:{...scope,title:'Supplier SOP',currentRevision:2}});
 const revision=await db.policyRevision.create({data:{...scope,policyId:policy.id,number:2,summary:'Fictional policy',
  file,fileHash:hashValue(file),status:'PUBLISHED',publishedAt:new Date(),createdById:o.userId,reviewerId:ad.userId}});
 const proposalKey='a'.repeat(64),theme='suppliers';
 const result={controls:[{key:proposalKey,theme,citations:[{evidenceId:file.id,page:1,quote:'Fictional assurance document 1.'}]}]};
 const imp=await db.programmeImport.create({data:{...scope,createdById:o.userId,inputHash:'b'.repeat(64),method:'SEARCH',status:'ACCEPTED',
  result,resultHash:hashValue(result),evidenceManifest:[file]}});
 const control=await db.managedControl.create({data:{...scope,importId:imp.id,proposalKey,theme,title:'New supplier checks',
  testProcedure:'Sample a supplier record.',description:'Fictional',ownerId:ed.userId,scheduledById:o.userId,intervalDays:28,nextReviewAt:new Date()}});
 await db.obligation.update({where:{id:task.id},data:{controlId:control.id}});
 const ref={runId:run.id,key:hashValue({sourceId:snapshot.sourceId,quote})};
 const preview=await previewAction(ad,ref);
 const input={...ref,planHash:preview.planHash,controlId:control.id,...preview.draft,confirmed:true,dueDate:future(),assigneeId:ed.userId,
  evidenceIds:[file.id],rationale:'The supplier procedure applies to these new purchases and requires a sample check.'};
 return {...f,scope,quote,preview,ref,input,control,profile,snapshot,revision,fileRecord:file,pending};
}

test('My day matches reviewed sources, active procedures, independent owners and approved files only',()=>scenario(async s=>{
 const {o,ed,ad,st,out,preview,ref,input,snapshot}=s;
 assert.equal((await pendingActions(ad)).items.length,1);
 assert.equal((await pendingActions(o)).own,1);
 assert.equal((await pendingActions(out)).items.length,0);
 await assert.rejects(()=>pendingActions(ed),rejects(403));
 await assert.rejects(()=>previewAction(out,ref),rejects(404));
 await assert.rejects(()=>previewAction(o,ref),rejects(403));
 await assert.rejects(()=>previewAction(ad,{...ref,controlId:randomUUID()}),rejects(409));
 assert.equal(preview.owner?.id,ed.userId);
 assert.equal(preview.evidence.files.length,1);
 assert.equal(preview.evidence.files[0].citations[0].location,'Page 1');
 assert.equal(preview.evidence.files[0].policies[0].title,'Supplier SOP');
 await assert.rejects(()=>approveAction(ad,{...input,confirmed:false},s.store));
 await assert.rejects(()=>approveAction(ad,{...input,assigneeId:st.userId},s.store),rejects(409));
 await assert.rejects(()=>approveAction(ad,{...input,evidenceIds:[s.pending.id]},s.store),rejects(409));
 await db.membership.update({where:{organizationId_userId:{...s.scope,userId:ed.userId}},data:{role:'VIEWER'}});
 assert.equal((await previewAction(ad,ref)).owner,null);
 await assert.rejects(()=>approveAction(ad,input,s.store),rejects(409));
 await db.regulatorySnapshot.update({where:{id:snapshot.id},data:{lastCheckedAt:new Date(Date.now()-8*86400000)}});
 assert.equal((await pendingActions(ad)).held,1);
 await assert.rejects(()=>previewAction(ad,ref),rejects(409));
 assert.equal(await db.intelligenceDecision.count({where:s.scope}),0);
}));

test('A changed procedure or damaged evidence blocks approval, including edits during storage retrieval',()=>scenario(async s=>{
 const {ad,input,store,scope,control,ref}=s;
 await assert.rejects(()=>approveAction(ad,input,{...store,get:async()=>new Uint8Array([9])}),rejects(409));
 await assert.rejects(()=>approveAction(ad,input,{...store,async get(k){
  await db.managedControl.update({where:{id:control.id},data:{testProcedure:'Changed while reading',version:{increment:1}}});
  return store.get(k);
 }}),rejects(409));
 assert.equal(await db.obligation.count({where:scope}),1);
 const revised=await previewAction(ad,ref);
 await db.evidence.update({where:{id:s.fileRecord.id},data:{reviewVersion:{increment:1}}});
 await assert.rejects(()=>approveAction(ad,{...input,planHash:revised.planHash},store),rejects(409));
 assert.equal((await previewAction(ad,ref)).evidence.unverified,true);
 assert.equal(await db.controlLink.count({where:scope}),0);
}));

test('Concurrent approvals make one open task and preserve exact references without recycling proof',()=>scenario(async s=>{
 const {ad,input,store,scope}=s;
 const results=await Promise.allSettled([approveAction(ad,input,store),approveAction(ad,input,store)]);
 assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
 const t=await db.obligation.findFirstOrThrow({where:{...scope,originKey:input.key},include:{evidence:true,controlLinks:true}});
 assert.equal(t.notes,input.action);assert.equal(t.assigneeId,s.ed.userId);assert.notEqual(t.status,'COMPLETE');
 assert.equal(t.evidence.length,0);assert.equal(t.controlLinks.length,1);
 assert.equal((await pendingActions(ad)).items.length,0);
 const audit=await db.auditEvent.findFirstOrThrow({where:{...scope,action:'intelligence.candidate_accepted'}});
 const record=(audit.details as any).actionReview;
 assert.equal(record.planHash,input.planHash);assert.equal(record.evidence[0].sha256,s.fileRecord.sha256);
 assert.deepEqual(record.evidence[0].revisionIds,[s.revision.id]);
 const receipt=await actionReceipt(ad,t.id);
 assert.equal(receipt.record?.files[0].filename,s.fileRecord.filename);
 await assert.rejects(()=>actionReceipt(s.out,t.id),rejects(404));
 await assert.rejects(()=>actionReceipt(s.ed,t.id),rejects(403));
 await db.evidence.update({where:{id:s.fileRecord.id},data:{reviewVersion:{increment:1}}});
 assert.equal((await actionReceipt(ad,t.id)).record?.files[0].filename,null);
}));

test('Saved AI drafts take precedence for identical passages and respect an existing dismissal',()=>scenario(async s=>{
 const {ad,scope,profile,snapshot,quote,input}=s;
 const analysis=groundSemanticOutput({obligations:[{quote,kind:'duty',subject:'Businesses',action:'Review each supplier before ordering.',
  applicabilityReason:'The business may be within this fictional scope.',conditions:[],exceptions:[],dateQuotes:[],controlIds:['suppliers'],questions:[]}],
  limitations:[]},{text:snapshot.bodyText,profile,sourceId:snapshot.sourceId});
 const run=await db.intelligenceRun.create({data:{...scope,snapshotId:snapshot.id,profileVersion:1,profile,createdById:s.o.userId,
  result:JSON.parse(JSON.stringify(analysis)),resultHash:hashValue(analysis),engineVersion:SEMANTIC_ENGINE_VERSION}});
 const queue=await pendingActions(ad);
 assert.equal(queue.items.length,1);assert.equal(queue.items[0].ai,true);
 const plan=await previewAction(ad,{runId:run.id,key:input.key});
 assert.equal(plan.interpretation?.meaningVerified,false);assert.match(plan.draft.action,/before ordering/);
 await dismissAction(ad,{runId:run.id,key:input.key,rationale:input.rationale,planHash:plan.planHash,
  controlId:plan.controlId,dismiss:true,confirmed:true});
 const workspace=await getIntelligenceWorkspace(ad);
 const sibling=workspace.runs.find(r=>r.id===input.runId)!;
 assert.equal(sibling.decisions.length,0);
 assert.equal(sibling.passageDecisions[0].decision,'DISMISSED');
 assert.equal(sibling.passageDecisions[0].runId,run.id);
 await assert.rejects(()=>decideCandidate(ad,input.runId,{candidateKey:input.key,decision:'ACCEPTED',rationale:input.rationale,
  title:input.title,dueDate:input.dueDate,assigneeId:input.assigneeId}),rejects(409));
 assert.equal((await pendingActions(ad)).items.length,0);
 await assert.rejects(()=>approveAction(ad,input,s.store),rejects(409));
}));

test('Dismissal requires a current proposal and never assigns work',()=>scenario(async s=>{
 const {ref,ad,input,scope}=s;
 const dismissal={...ref,controlId:input.controlId,planHash:input.planHash,dismiss:true,confirmed:true,rationale:input.rationale};
 await assert.rejects(()=>dismissAction(ad,{...dismissal,planHash:'b'.repeat(64)}),rejects(409));
 await assert.rejects(()=>dismissAction(ad,{...dismissal,rationale:'skip'}));
 await dismissAction(ad,dismissal);
 await assert.rejects(()=>dismissAction(ad,dismissal),rejects(409));
 assert.equal((await pendingActions(ad)).items.length,0);
 assert.equal(await db.obligation.count({where:scope}),1);
 assert.equal(await db.controlLink.count({where:scope}),0);
}));

test('A newer unreviewed version blocks prior work and a new profile removes old drafts',()=>scenario(async s=>{
 const {scope,ad,input,store,snapshot,ref}=s;
 const later=await db.regulatorySnapshot.create({data:{...scope,sourceId:snapshot.sourceId,title:'Later version',url:snapshot.url,
  bodyText:snapshot.bodyText+' Revised.',contentHash:sourceTextHash(snapshot.bodyText+' Revised.'),capturedById:s.o.userId}});
 assert.equal((await pendingActions(ad)).items.length,0);
 await assert.rejects(()=>approveAction(ad,input,store),rejects(409));
 await db.regulatorySnapshot.delete({where:{id:later.id}});
 await saveBusinessProfile(s.o,{activities:['premises'],jurisdictions:['England']},1);
 await assert.rejects(()=>previewAction(ad,ref),rejects(409));
 assert.equal((await pendingActions(ad)).items.length,0);
}));

test('A reviewed publication without an analysis can be prepared locally for another administrator',()=>scenario(async s=>{
 const {ad,o,ed,scope}=s;
 await db.intelligenceRun.deleteMany({where:scope});
 const queue=await pendingActions(ad);
 assert.equal(queue.ready.length,1);
 const {title,...d}=queue.ready[0];
 assert.equal(title,s.snapshot.title);
 const data={...d,prepare:true};
 await assert.rejects(()=>prepareAction(ed,data),rejects(403));
 await assert.rejects(()=>prepareAction(ad,{...data,profileVersion:5}),rejects(409));
 assert.equal((await prepareAction(ad,data)).reused,false);
 assert.equal((await prepareAction(ad,data)).reused,true);
 assert.equal((await pendingActions(ad)).items.length,0);
 assert.equal((await pendingActions(o)).items.length,1);
 assert.equal((await pendingActions(o)).ready.length,0);
}));
