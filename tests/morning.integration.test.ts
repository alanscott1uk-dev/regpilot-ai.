import test from 'node:test';
import assert from 'node:assert/strict';
import {db} from '../lib/server/db';
import {morningDesk,assignSourceChecks} from '../lib/server/morning-service';
import {assuranceFixture,future,rejects} from './helpers/assurance-fixture';
import {morningFixture} from './helpers/morning-fixture';

test('morning review assignments are scoped, atomic, race safe, current and retain existing work after recovery',async()=>{
 const old=process.env.REGPILOT_AI_ALLOWED_EMAILS;
 const {cleanup,o,ed,st,out}=await assuranceFixture();
 try{
  const primary=morningFixture();
  const load=async()=>({report:primary,primary});
  const brief=await morningDesk(ed,load);
  const items=brief.texts.gaps.filter(x=>x.state!=='manual').map(({id,receipt})=>({id,receipt}));
  const v={ownerId:ed.userId,dueDate:future(2),items,confirmed:true};
  const scope={organizationId:o.organizationId,category:'Official source review'};
  await assert.rejects(()=>assignSourceChecks(st,v,load),rejects(403));
  await assert.rejects(()=>assignSourceChecks(o,{...v,ownerId:out.userId},load),rejects(403));
  await assert.rejects(()=>assignSourceChecks(o,{...v,items:[items[0],{...items[1],receipt:'a'.repeat(64)}]},load),rejects(409));
  await assert.rejects(()=>assignSourceChecks(o,{...v,items:[items[0],items[0]]},load));
  await assert.rejects(()=>assignSourceChecks(o,v,async()=>({report:primary,primary:null})),rejects(409));
  assert.equal(await db.obligation.count({where:scope}),0);
  const pair=await Promise.all([assignSourceChecks(o,v,load),assignSourceChecks(ed,v,load)]);
  assert.equal(pair.flatMap(x=>x.results).filter(x=>!x.reused).length,2);
  const tasks=await db.obligation.findMany({where:scope});
  assert.equal(tasks.length,2);
  assert.ok(tasks.every(t=>t.assigneeId===ed.userId&&t.sourceCheckedAt===null&&t.status==='OPEN'));
  assert.equal(await db.auditEvent.count({where:{organizationId:o.organizationId,entityId:{in:tasks.map(t=>t.id)}}}),2);
  assert.ok(!(await morningDesk(out,load)).texts.gaps.some(g=>g.taskId));
  assert.equal((await morningDesk(o,load)).texts.gaps.filter(g=>g.taskId).length,2);
  const recovered=morningFixture([]);
  assert.equal((await morningDesk(o,async()=>({report:recovered,primary:recovered}))).outstanding.length,2);
  const offline=await morningDesk(o,async()=>{throw Error('outage');});
  assert.equal(offline.review,null);assert.equal(offline.texts.state,'unknown');
  assert.equal(offline.outstanding.length,2);
  await db.obligation.updateMany({where:scope,data:{status:'COMPLETE'}});
  assert.ok((await assignSourceChecks(o,v,load)).results.every(r=>r.reused));
  assert.equal(await db.obligation.count({where:scope}),2);
 }finally{
  await cleanup();
  if(old===undefined)delete process.env.REGPILOT_AI_ALLOWED_EMAILS;else process.env.REGPILOT_AI_ALLOWED_EMAILS=old;
 }
});
