import test from 'node:test';
import assert from 'node:assert/strict';
import {assuranceFixture,rejects} from './helpers/assurance-fixture';
import {db} from '../lib/server/db';
import {transaction} from '../lib/server/workspace-transaction';
import {workspaceSnapshot} from '../lib/server/workspace-snapshot';
import {pendingActions} from '../lib/server/action-review';
import {horizonWorkspace} from '../lib/server/horizon-service';
import {trialWorkspace} from '../lib/server/capability-trial-service';
import {reviewCapacity} from '../lib/server/review-capacity';
import {morningDesk} from '../lib/server/morning-service';

function gate(){
 let open!:()=>void;
 const ready=new Promise<void>(resolve=>{open=resolve;});
 return {open,ready};
}
async function scenario(fn:(fixture:Awaited<ReturnType<typeof assuranceFixture>>)=>Promise<void>){
 const old=process.env.REGPILOT_AI_ALLOWED_EMAILS;
 const fixture=await assuranceFixture();
 try{await fn(fixture);}
 finally{await fixture.cleanup();if(old===undefined)delete process.env.REGPILOT_AI_ALLOWED_EMAILS;else process.env.REGPILOT_AI_ALLOWED_EMAILS=old;}
}

test('Desk reads complete on committed data while a workspace writer is still holding the lock',()=>scenario(async f=>{
 const inside=gate(),release=gate();
 const writer=transaction(f.o,async tx=>{
  await tx.obligation.update({where:{id:f.task.id},data:{title:'Private until committed'}});
  inside.open();await release.ready;
 });
 const read=()=>workspaceSnapshot(f.ad,tx=>tx.obligation.findFirstOrThrow({where:{id:f.task.id,organizationId:f.a.id}}));
 let timer:ReturnType<typeof setTimeout>|undefined;
 try{
  await inside.ready;
  const reads=Promise.all([read(),pendingActions(f.ad),trialWorkspace(f.ad),reviewCapacity(f.ad),horizonWorkspace(f.ad),
    morningDesk(f.ad,async()=>({report:null,primary:null}))]);
  const [task]=await Promise.race([reads,new Promise<never>((_,reject)=>{
   timer=setTimeout(()=>reject(Error('Report blocked behind an uncommitted write')),3500);
  })]);
  assert.equal(task.title,f.task.title);
 }finally{clearTimeout(timer);release.open();await writer;}
 assert.equal((await read()).title,'Private until committed');
}));

test('The database enforces read-only execution, repeatable reads and a final membership check',()=>scenario(async f=>{
 await assert.rejects(()=>workspaceSnapshot(f.o,tx=>tx.obligation.update({where:{id:f.task.id},data:{title:'Must never commit'}})),
  (e:any)=>/read.only|25006/i.test(String(e)));
 const where={id:f.task.id};
 const snapshot=await workspaceSnapshot(f.ad,async tx=>{
  const first=await tx.obligation.findUniqueOrThrow({where});
  await db.obligation.update({where,data:{title:'New committed title'}});
  return [first.title,(await tx.obligation.findUniqueOrThrow({where})).title];
 });
 assert.deepEqual(snapshot,[f.task.title,f.task.title]);
 await assert.rejects(()=>workspaceSnapshot(f.ad,async tx=>{
  const result=await tx.obligation.count({where:{organizationId:f.a.id}});
  await db.membership.update({where:{organizationId_userId:{organizationId:f.a.id,userId:f.ad.userId}},data:{role:'VIEWER'}});
  return result;
 }),rejects(403));
 await assert.rejects(()=>pendingActions(f.ad),rejects(403));
}));

test('A contending writer observes the previous commit and releases its connection between admission attempts',()=>scenario(async f=>{
 const acquired=gate(),release=gate();
 const first=transaction(f.ad,async tx=>{
  await tx.obligation.update({where:{id:f.task.id},data:{title:'New owner decision'}});
  acquired.open();await release.ready;
 });
 await acquired.ready;
 let entered=0;
 const next=transaction(f.o,async tx=>{
  entered++;
  const row=await tx.obligation.findUniqueOrThrow({where:{id:f.task.id}});
  return row.title;
 });
 try{
  const other=await transaction(f.out,tx=>tx.obligation.count({where:{organizationId:f.b.id}}));
  assert.equal(other,0);
  await new Promise(r=>setTimeout(r,50));assert.equal(entered,0);
 }finally{release.open();await first;}
 assert.equal(await next,'New owner decision');assert.equal(entered,1);
}));

test('Twenty-four simultaneous read-modify-write commands preserve every committed change',()=>scenario(async f=>{
 const where={id:f.task.id};
 await db.obligation.update({where,data:{notes:''}});
 await Promise.all(Array.from({length:24},(_,i)=>transaction(f.o,async tx=>{
  const state=await tx.obligation.findUniqueOrThrow({where,select:{notes:true}});
  const values=state.notes?state.notes.split(','):[];
  assert.ok(!values.includes(String(i)));
  await tx.obligation.update({where,data:{notes:[...values,String(i)].join(',')}});
 })));
 const saved=await db.obligation.findUniqueOrThrow({where});
 assert.deepEqual(saved.notes.split(',').map(Number).sort((a,b)=>a-b),Array.from({length:24},(_,i)=>i));
}));
