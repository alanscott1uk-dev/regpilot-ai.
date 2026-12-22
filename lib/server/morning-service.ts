import {workspaceSnapshot} from './workspace-snapshot';
import {z} from 'zod';
import {createHash} from 'node:crypto';
import {transaction} from './workspace-transaction';
import {IntelligenceError} from './workspace-error';
import {requireMember,WRITER} from './workspace-member';
import {readMonitoredHorizon,horizonWorkspace} from './horizon-service';
import type {AuthorizedContext} from './authorization';
import type {Review} from '../horizon/briefing';
import {morningReview} from '../horizon/morning';
import {catalogueHealth} from '../horizon/text-check';

type Gap=ReturnType<typeof catalogueHealth>['gaps'][number];
function receipt(g:Gap,checkedAt:string|null){
 return createHash('sha256').update(JSON.stringify([g.id,g.url,g.state,g.state==='manual'?null:checkedAt])).digest('hex');
}
function sourceKey(g:Gap){
 return 'text:'+createHash('sha256').update(g.id).digest('hex').slice(0,24)+':';
}
const unavailable=()=>({report:null,primary:null});
type Load=()=>Promise<Awaited<ReturnType<typeof readMonitoredHorizon>>|ReturnType<typeof unavailable>>;

export async function morningDesk(ctx:AuthorizedContext,load:Load=readMonitoredHorizon){
 const profile=await horizonWorkspace(ctx);
 const {report,primary}=await load().catch(unavailable);
 const texts=catalogueHealth(primary);
 const activities=Array.isArray(profile.activities)?profile.activities.filter((a):a is string=>typeof a==='string'):[];
 const review=report?morningReview(report,{...profile,activities,decisions:profile.decisions as Review[]}):null;
 return workspaceSnapshot(ctx,async tx=>{
  const tasks=await tx.obligation.findMany({where:{organizationId:ctx.organizationId,
   automationKey:{startsWith:'text:'},status:{not:'COMPLETE'}},
   select:{id:true,title:true,automationKey:true,ownerName:true,dueDate:true},orderBy:[{dueDate:'asc'},{id:'asc'}],take:101});
  const gaps=texts.gaps.map(g=>{
   const task=tasks.find(t=>t.automationKey?.startsWith(sourceKey(g)));
   return {...g,receipt:receipt(g,texts.checkedAt),taskId:task?.id??null,owner:task?.ownerName??null};
  }).sort((a,b)=>Number(a.state==='manual')-Number(b.state==='manual'));
  const linked=new Set(gaps.map(g=>g.taskId));
  return {organizationId:ctx.organizationId,review,texts:{...texts,gaps},moreTasks:tasks.length>100,
   outstanding:tasks.slice(0,100).filter(t=>!linked.has(t.id)).map(t=>({id:t.id,title:t.title,owner:t.ownerName,dueDate:t.dueDate.toISOString().slice(0,10)}))};
 });
}

const requestSchema=z.object({
 ownerId:z.uuid(),dueDate:z.iso.date(),confirmed:z.literal(true),
 items:z.array(z.object({id:z.string().regex(/^[a-z0-9-]{1,100}$/),receipt:z.string().regex(/^[0-9a-f]{64}$/)}).strict()).min(1).max(12)
}).strict();
export async function assignSourceChecks(ctx:AuthorizedContext,input:unknown,load:Load=readMonitoredHorizon){
 const v=requestSchema.parse(input);
 if(new Set(v.items.map(g=>g.id)).size!==v.items.length)throw new IntelligenceError('Select each source once.');
 await transaction(ctx,tx=>requireMember(tx,ctx,WRITER));
 const {primary}=await load().catch(unavailable);
 return transaction(ctx,async tx=>{
  await requireMember(tx,ctx,WRITER);
  const owner=await requireMember(tx,{...ctx,userId:v.ownerId},WRITER);
  const today=new Date().toISOString().slice(0,10),due=new Date(v.dueDate+'T00:00:00Z');
  if(v.dueDate<today||+due>Date.now()+365*86400000)throw new IntelligenceError('Choose a target within the next year.');
  const texts=catalogueHealth(primary);
  const results=[];
  for(const row of v.items){
   const g=texts.gaps.find(s=>s.id===row.id);
   if(!g||receipt(g,texts.checkedAt)!==row.receipt||
      (g.state!=='manual'&&texts.state!=='partial'))
     throw new IntelligenceError('The source check changed or expired. Reload before assigning.',409);
   const prefix=sourceKey(g);
   // One open task per publication. A retry of a completed check cannot open it again.
   // An explicit later manual review is a new cycle only with a different target date.
   const cycle=g.state==='manual'?v.dueDate:row.receipt.slice(0,32);
   const automationKey=prefix+cycle;
   const existing=await tx.obligation.findFirst({where:{organizationId:ctx.organizationId,
    OR:[{automationKey: {startsWith:prefix},status:{not:'COMPLETE'}},{automationKey}]},
    orderBy:[{createdAt:'desc'},{id:'desc'}],select:{id:true}});
   if(existing){results.push({id:existing.id,reused:true});continue;}
   const why=g.state==='manual'?'The publisher requires a manual check.':g.state==='denied'?
    'Automated access was denied. Use the official publisher’s permitted access route.':'The official text could not be retrieved.';
   const task=await tx.obligation.create({data:{organizationId:ctx.organizationId,automationKey,
    title:('Check '+g.agency+' · '+g.title).slice(0,160),category:'Official source review',
    sourceUrl:g.url,ownerName:owner.email,assigneeId:v.ownerId,dueDate:due,status:'OPEN',
    notes:why+' Inspect the current publication, record its version and any relevant changes, and attach evidence for review. Escalate if unavailable. This is an internal target. Applicability remains undecided.'},select:{id:true}});
   await tx.auditEvent.create({data:{organizationId:ctx.organizationId,actorId:ctx.userId,entityId:task.id,
    entityType:'Obligation',action:'obligation.created',details:{via:'desk_source_check',sourceId:g.id,
     sourceUrl:g.url,state:g.state,receipt:row.receipt,checkedAt:g.state==='manual'?null:texts.checkedAt,
     runId:g.state==='manual'?null:primary?.runId??null,assigneeId:v.ownerId,dueDate:v.dueDate}}});
   results.push({id:task.id,reused:false});
  }
  return {organizationId:ctx.organizationId,results};
 });
}
