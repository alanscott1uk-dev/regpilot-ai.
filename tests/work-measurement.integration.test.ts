import test from 'node:test';
import assert from 'node:assert/strict';
import {db} from '../lib/server/db';
import {assuranceFixture,rejects} from './helpers/assurance-fixture';
import {changeTime,timePanel,weeklyResults} from '../lib/server/work-measurement';
import {createEvidence,reviewEvidence} from '../lib/server/evidence-service';
import {workCompletion,completeWork} from '../lib/server/work-completion-service';
import {fixturePdf} from './helpers/pdf-fixture.mjs';
import {workWeek} from '../lib/work-week';

const reason='Compared the same fixed sample and output with the recorded earlier process.';
async function example(fn:(f:Awaited<ReturnType<typeof assuranceFixture>>)=>Promise<void>){
 const old=process.env.REGPILOT_AI_ALLOWED_EMAILS;
 const f=await assuranceFixture();
 try{await fn(f);}finally{await f.cleanup();if(old===undefined)delete process.env.REGPILOT_AI_ALLOWED_EMAILS;else process.env.REGPILOT_AI_ALLOWED_EMAILS=old;}
}
async function create(f:Awaited<ReturnType<typeof assuranceFixture>>){
 const prior=await f.file();
 const task=await db.obligation.create({data:{title:'Fictional stock check',category:'Operations',organizationId:f.a.id,ownerName:f.editor.email,assigneeId:f.ed.userId,dueDate:new Date()}});
 const input={operation:'start',taskId:task.id,method:reason,baselineSeconds:800,baselineEdits:2,fileId:prior.id,confirmed:true,updatedAt:task.updatedAt.toISOString()};
 return {prior,task,input};
}
test('A completed task preserves baseline, active time, corrections and review. Changed proof holds results',()=>example(async f=>{
 const {ed,ad,o,out,store}=f,{task,input,prior}=await create(f),taskId=task.id;
 assert.equal((await timePanel(ed,taskId)).options[0].id,prior.id);
 await assert.rejects(()=>changeTime(ad,input,store),rejects(403));
 await assert.rejects(()=>timePanel(out,taskId),rejects(404));
 const started=await changeTime(ed,input,store);
 await assert.rejects(()=>changeTime(ed,input,store),rejects(409));
 const proof=await createEvidence(ed,taskId,'output.pdf',fixturePdf([['Fictional work checked and independently reviewed.']]),
  {storage:store,scan:async()=>({status:'CLEAN' as const,engine:'fixture'})});
 await reviewEvidence(o,proof.id,{decision:'APPROVED',version:1,notes:reason},store);
 await new Promise(resolve=>setTimeout(resolve,1050));
 const paused=await changeTime(ed,{operation:'pause',taskId,token:started.token},store);
 const atPause=(await timePanel(ed,taskId)).session!;
 assert.ok(atPause.elapsedSeconds>=1);
 const readiness=await workCompletion(ed,taskId);assert.ok(readiness.ready,JSON.stringify(readiness.blockers));
 await completeWork(ed,taskId,{token:readiness.token!,evidenceIds:[proof.id],notes:reason,confirm:true},{storage:store});
 assert.equal((await weeklyResults(ad,null)).entries[0].status,'needsCount');
 const sent=await changeTime(ed,{operation:'submit',token:paused.token,taskId,edits:1,statement:reason,confirmed:true},store);
 const review={operation:'review',taskId,token:sent.token,accept:true,reason,confirmed:true};
 await assert.rejects(()=>changeTime(ed,review,store),rejects(403));
 await assert.rejects(()=>changeTime(ad,review,{...store,async get(){return new Uint8Array([1]);}}),rejects(409));
 const written=await Promise.allSettled([changeTime(ad,review,store),changeTime(o,review,store)]);
 assert.equal(written.filter(r=>r.status==='fulfilled').length,1);
 const report=await weeklyResults(ad,null);
 assert.equal(report.totals.netSeconds,800-atPause.elapsedSeconds);assert.equal(report.totals.edits,1);
 assert.equal((await weeklyResults(f.re,null)).entries.length,0);
 assert.equal((await weeklyResults(out,null)).entries.length,0);
 assert.equal((await weeklyResults(ed,workWeek(report.week).previous)).entries.length,0);
 assert.doesNotMatch(JSON.stringify(report),/fictional-1.pdf|output.pdf|storageKey|@example/);
 await db.evidence.update({where:{id:proof.id},data:{reviewVersion:{increment:1}}});
 const held=await weeklyResults(o,null);
 assert.equal(held.totals.netSeconds,null);assert.equal(held.entries[0].status,'stale');
}));
test('Concurrent starts allow one running clock per person. Paused, resumed and withdrawn work remains visible',()=>example(async f=>{
 const {ed,store}=f;
 const examples=[await create(f),await create(f)];
 const results=await Promise.allSettled(examples.map(e=>changeTime(ed,e.input,store)));
 assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
 const index=results.findIndex(r=>r.status==='fulfilled');
 const taskId=examples[index].task.id;
 const first=(await timePanel(ed,taskId)).session!;
 const paused=await changeTime(ed,{operation:'pause',taskId,token:first.token});
 await assert.rejects(()=>changeTime(ed,{operation:'resume',taskId,token:first.token}),rejects(409));
 const running=await changeTime(ed,{operation:'resume',taskId,token:paused.token});
 await changeTime(ed,{operation:'withdraw',taskId,reason,token:running.token});
 await changeTime(ed,examples[1-index].input,store);
 const report=await weeklyResults(f.ad,null);
 assert.equal(report.totals.total,2);assert.equal(report.totals.held,1);assert.equal(report.totals.netSeconds,null);
 await assert.rejects(()=>changeTime(ed,examples[index].input,store),rejects(409));
}));
test('Changed baseline bytes fail before a task starts and a changed audit record cannot produce a report',()=>example(async f=>{
 const {task,input}=await create(f);
 await assert.rejects(()=>changeTime(f.ed,input,{...f.store,async get(){return new Uint8Array([8]);}}),rejects(409));
 assert.equal((await timePanel(f.ed,task.id)).canStart,true);
 await changeTime(f.ed,input,f.store);
 await db.auditEvent.updateMany({where:{organizationId:f.a.id,entityId:task.id,action:'timing.start'},data:{details:{invalid:true}}});
 await assert.rejects(()=>weeklyResults(f.ad,null),rejects(409));
}));
