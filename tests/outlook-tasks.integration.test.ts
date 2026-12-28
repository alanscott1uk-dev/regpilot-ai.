import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {assuranceFixture,rejects} from './helpers/assurance-fixture';
import {db} from '../lib/server/db';
import {createOutlookTasks} from '../lib/server/outlook-tasks';
import {createWork} from '../lib/server/work-hub-service';

const items=Array.from({length:25},(_,i)=>({
 officeKey:i.toString(16).padStart(64,'0'),title:'Fictional renewal '+i,dueDate:'2027-01-20'
}));
const registration={client:randomUUID(),tenant:randomUUID()};

test('Overlapping Outlook selections, a single import and retries preserve original assignments, completed work and audit records',async()=>{
 const f=await assuranceFixture();
 const before=process.env.REGPILOT_DESK_MICROSOFT;
 try{
  const request={items,assigneeId:f.ed.userId};
  process.env.REGPILOT_DESK_MICROSOFT=JSON.stringify({[f.a.id]:registration});
  await assert.rejects(createOutlookTasks(f.out,{...request,assigneeId:f.out.userId}),rejects(403));
  await assert.rejects(createOutlookTasks(f.st,request),rejects(403));
  await assert.rejects(createOutlookTasks(f.o,{...request,assigneeId:f.st.userId}),rejects(409));
  await assert.rejects(createOutlookTasks(f.o,{...request,assigneeId:f.out.userId}),rejects(409));
  const single={title:'Previously reviewed',category:'Outlook',dueDate:'2027-04-23',assigneeId:f.ad.userId};
  const prior=await createWork(f.o,single,items[0].officeKey);
  const completed=await db.obligation.update({where:{id:prior.id},data:{status:'COMPLETE'}});
  const [a,b,c]=await Promise.all([
   createOutlookTasks(f.o,request),
   createOutlookTasks(f.ed,{...request,items:[...items].reverse()}),
   createWork(f.ad,single,items[1].officeKey)
  ]);
  assert.equal(a.items[0].id,prior.id);assert.ok(a.items[0].reused);
  assert.deepEqual(a.items.map(i=>i.id),b.items.map(i=>i.id).reverse());
  assert.equal(a.items[1].id,c.id);
  assert.equal([...a.items,...b.items,c].filter(i=>!('reused' in i&&i.reused)).length,24);
  const retry=await createOutlookTasks(f.ed,{...request,assigneeId:f.o.userId});
  assert.ok(retry.items.every(i=>i.reused));
  assert.deepEqual(await db.obligation.findUniqueOrThrow({where:{id:prior.id}}),completed);
  const audit=await db.auditEvent.findMany({where:{organizationId:f.a.id,action:'obligation.created'}});
  assert.equal(audit.length,25);assert.equal(new Set(audit.map(i=>i.entityId)).size,25);
  assert.ok(!JSON.stringify(audit).includes(items[0].officeKey));
  process.env.REGPILOT_DESK_MICROSOFT=JSON.stringify({[f.b.id]:registration});
  await assert.rejects(createOutlookTasks(f.ed,request),rejects(403));
  const other=await createOutlookTasks(f.out,{items:[items[0]],assigneeId:f.out.userId});
  assert.equal(other.items[0].reused,false);assert.notEqual(other.items[0].id,prior.id);
 }finally{
  if(before===undefined)delete process.env.REGPILOT_DESK_MICROSOFT;else process.env.REGPILOT_DESK_MICROSOFT=before;
  await f.cleanup();
 }
});

test('An audit write failure rolls back every Outlook task before a successful retry',async()=>{
 const url=new URL(process.env.DATABASE_URL||'');
 assert.ok(['localhost','127.0.0.1','[::1]'].includes(url.hostname)&&['/regpilot','/postgres'].includes(url.pathname),
  'Audit failure injection requires the disposable local test database.');
 const f=await assuranceFixture(),before=process.env.REGPILOT_DESK_MICROSOFT;
 // Test-only trigger scoped to this random fixture on the disposable database.
 const name='reject_outlook_'+f.a.id.replaceAll('-','');
 try{
  process.env.REGPILOT_DESK_MICROSOFT=JSON.stringify({[f.a.id]:registration});
  const request={items,assigneeId:f.ed.userId};
  await db.$executeRawUnsafe(`CREATE FUNCTION "${name}"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test audit interruption'; END $$`);
  await db.$executeRawUnsafe(`CREATE TRIGGER "${name}" BEFORE INSERT ON "AuditEvent" FOR EACH ROW WHEN (NEW."organizationId"='${f.a.id}') EXECUTE FUNCTION "${name}"()`);
  await assert.rejects(createOutlookTasks(f.ed,request),/test audit interruption/);
  const where={organizationId:f.a.id,category:'Outlook'};
  assert.equal(await db.obligation.count({where}),0);
  await db.$executeRawUnsafe(`DROP TRIGGER "${name}" ON "AuditEvent"`);
  const saved=await createOutlookTasks(f.ed,request);
  assert.equal(saved.items.filter(i=>!i.reused).length,25);
  assert.equal(await db.obligation.count({where}),25);
 }finally{
  await db.$executeRawUnsafe(`DROP FUNCTION IF EXISTS "${name}"() CASCADE`);
  if(before===undefined)delete process.env.REGPILOT_DESK_MICROSOFT;else process.env.REGPILOT_DESK_MICROSOFT=before;
  await f.cleanup();
 }
});
