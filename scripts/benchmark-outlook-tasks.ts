// Local database service calls only. No Microsoft traffic, network login or human timing.
import assert from 'node:assert/strict';
import {randomUUID,randomBytes} from 'node:crypto';
import {assuranceFixture} from '../tests/helpers/assurance-fixture';
import {createOutlookTasks} from '../lib/server/outlook-tasks';
import {createWork} from '../lib/server/work-hub-service';
import {db} from '../lib/server/db';

function stats(t:number[]){
 const sorted=[...t].sort((a,b)=>a-b);
 const middle=Math.floor(t.length/2);
 return {medianMs:+((sorted[middle-1]+sorted[middle])/2).toFixed(2),
  p95Ms:+sorted[Math.ceil(.95*t.length)-1].toFixed(2)};
}
async function main(){
 const url=new URL(process.env.DATABASE_URL||'');
 assert.ok(['127.0.0.1','localhost'].includes(url.hostname)&&['/regpilot','/postgres'].includes(url.pathname));
 assert.equal(process.env.REGPILOT_DISPOSABLE_TEST,'true');
 const f=await assuranceFixture();
 try{
  process.env.REGPILOT_DESK_MICROSOFT=JSON.stringify({[f.a.id]:{client:randomUUID(),tenant:randomUUID()}});
  const single:number[]=[],batch:number[]=[],size=25,pairs=20;
  const expected=new Map<string,string>();
  async function run(mode:'single'|'batch',round:number){
   const items=Array.from({length:size},(_,i)=>({title:'Fictional return '+round+' / '+i,dueDate:'2027-01-12',officeKey:randomBytes(32).toString('hex')}));
   const assigneeId=f.ed.userId;
   const results:{id:string;title:string}[]=[];
   const t=performance.now();
   if(mode==='batch')results.push(...(await createOutlookTasks(f.ed,{assigneeId,items})).items);
   else for(const {title,dueDate,officeKey} of items)results.push(await createWork(f.ed,{
    title,dueDate,assigneeId,category:'Outlook',notes:'Selected from flagged Outlook email. Check the original before acting.'
   },officeKey));
   const elapsed=performance.now()-t;
   if(round>0)(mode==='batch'?batch:single).push(elapsed);
   assert.equal(results.length,size);
   for(const [i,r] of results.entries()){
    assert.equal(r.title,items[i].title);assert.ok(!expected.has(r.id));expected.set(r.id,r.title);
   }
  }
  for(let i=0;i<=pairs;i++){
   await run(i%2?'batch':'single',i);await run(i%2?'single':'batch',i);
  }
  const organizationId=f.a.id;
  const saved=await db.obligation.findMany({where:{organizationId,category:'Outlook'}});
  const audits=await db.auditEvent.findMany({where:{organizationId,action:'obligation.created'}});
  assert.equal(saved.length,expected.size);assert.equal(audits.length,expected.size);
  const audited=new Set(audits.map(a=>a.entityId));
  for(const task of saved){
   assert.equal(task.title,expected.get(task.id));assert.ok(audited.has(task.id));
   assert.equal(task.assigneeId,f.ed.userId);assert.equal(task.dueDate.toISOString().slice(0,10),'2027-01-12');
  }
  console.log(JSON.stringify({pairs,size,order:'alternating after one warmup pair',
   single:stats(single),batch:stats(batch),batchFaster:batch.filter((v,i)=>v<single[i]).length,
   checkedIncludingWarmup:{tasks:saved.length,uniqueAuditRecords:audited.size},singleMs:single,batchMs:batch}));
 }finally{await f.cleanup();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
