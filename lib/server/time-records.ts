import type {Prisma} from '@prisma/client';
import {z} from 'zod';
import type {AuthorizedContext} from './authorization';
import {IntelligenceError} from './workspace-error';
import {hashValue} from '../regulatory/intelligence';
import {reviewedFileSchema} from './reviewed-files';
import {verifiedCompletionEvent} from './work-completion-service';
import {allowedEmail} from '../ai/security.mjs';
import {ADMIN,WRITER} from './workspace-member';

type Tx=Prisma.TransactionClient;
const entityType='TaskTimeComparison';
export const hash=z.string().regex(/^[0-9a-f]{64}$/);
const rowSchema=z.object({
 taskId:z.uuid(),worker:z.uuid(),category:z.string(),title:z.string(),taskHash:hash,
 method:z.string(),baselineSeconds:z.number().int().positive(),baselineEdits:z.number().int().nonnegative(),
 baseline:reviewedFileSchema,startedAt:z.iso.datetime(),at:z.iso.datetime(),activeMs:z.number().int().nonnegative(),
 status:z.enum(['running','paused','review','approved','rejected','withdrawn']),
 edits:z.number().int().nonnegative().nullable(),statement:z.string(),reviewer:z.uuid().nullable(),reason:z.string(),
 completion:hash.nullable(),proof:z.array(reviewedFileSchema),previous:hash.nullable()
}).strict();
export type TimeRow=z.infer<typeof rowSchema>;
export type StoredTime={row:TimeRow;token:string};
export const timingTask={id:true,title:true,category:true,notes:true,assigneeId:true,status:true,controlId:true,originKey:true,
 updatedAt:true,completedAt:true,completionException:true} satisfies Prisma.ObligationSelect;
export type TimingTask=Prisma.ObligationGetPayload<{select:typeof timingTask}>;
export function scopeHash(t:TimingTask){
 return hashValue([t.id,t.title,t.category,t.notes,t.assigneeId,t.controlId,t.originKey]);
}
export function conflict(text:string):never{throw new IntelligenceError(text,409);}
const selection={entityId:true,organizationId:true,action:true,actorId:true,details:true,createdAt:true} as const;
type Event=Prisma.AuditEventGetPayload<{select:typeof selection}>;
function unpack(e:Event):StoredTime{
 const parsed=z.object({row:rowSchema,token:hash}).safeParse(e.details);
 if(!parsed.success)conflict('A timing record failed verification. No result was calculated.');
 const {row,token}=parsed.data;
 if(row.taskId!==e.entityId||row.at!==e.createdAt.toISOString()||token!==hashValue([e.organizationId,e.actorId,e.action,row]))
  conflict('A timing record changed. No result was calculated.');
 return {row,token};
}
export async function lastTime(tx:Tx,ctx:AuthorizedContext,taskId:string){
 const event=await tx.auditEvent.findFirst({where:{organizationId:ctx.organizationId,entityType,entityId:taskId},
  orderBy:[{createdAt:'desc'},{id:'desc'}],select:selection});
 return event?unpack(event):null;
}
export async function appendTime(tx:Tx,ctx:AuthorizedContext,operation:string,input:TimeRow){
 const row=rowSchema.parse(input),action='timing.'+operation;
 const token=hashValue([ctx.organizationId,ctx.userId,action,row]);
 await tx.auditEvent.create({data:{organizationId:ctx.organizationId,actorId:ctx.userId,entityType,entityId:row.taskId,
  action,createdAt:new Date(row.at),details:{row,token}}});
 return {taskId:row.taskId,token,status:row.status,organizationId:ctx.organizationId};
}
// At most one running segment per operator in this organisation. Completion stops it automatically.
export async function noOverlap(tx:Tx,c:AuthorizedContext){
 const active=await tx.$queryRaw<{id:string}[]>`
  SELECT o.id FROM "AuditEvent" e JOIN "Obligation" o ON o."organizationId"=e."organizationId" AND o.id::text=e."entityId"
  WHERE e."organizationId"=${c.organizationId}::uuid AND e."entityType"=${entityType}
  AND e."actorId"=${c.userId}::uuid AND e.action IN ('timing.start','timing.resume') AND o.status<>'COMPLETE'
  AND NOT EXISTS (SELECT 1 FROM "AuditEvent" n WHERE n."organizationId"=e."organizationId"
    AND n."entityType"=e."entityType" AND n."entityId"=e."entityId" AND n."createdAt">e."createdAt") LIMIT 1`;
 if(active.length)conflict('Pause the other running comparison in Weekly results before starting another.');
}
export function activeMs(row:TimeRow,task:TimingTask,now:Date){
 const end=Math.min(now.getTime(),task.completedAt?.getTime()??Infinity);
 return row.activeMs+(row.status==='running'?Math.max(0,end-Date.parse(row.at)):0);
}

// Build the entire week from bounded, tenant-scoped batch reads. No per-task database calls.
export async function timeCohort(tx:Tx,c:AuthorizedContext,from:Date,until:Date,team:boolean){
 const organizationId=c.organizationId;
 const starts=await tx.auditEvent.findMany({where:{organizationId,entityType,action:'timing.start',createdAt:{gte:from,lt:until},
  ...(team?{}:{actorId:c.userId})},select:selection,orderBy:[{createdAt:'desc'},{id:'desc'}],take:1001});
 if(starts.length>1000)conflict('More than 1,000 measured starts. Totals are withheld to avoid a partial report.');
 const ids=starts.map(s=>s.entityId);
 if(!ids.length)return [];
 if(new Set(ids).size!==ids.length)conflict('Duplicate timing starts. Totals withheld.');
 const events=await tx.auditEvent.findMany({where:{organizationId,entityType,entityId:{in:ids}},
  orderBy:[{createdAt:'asc'},{id:'asc'}],select:selection,take:10001});
 if(events.length>10000)conflict('Timing history exceeds the reporting limit. No partial totals are shown.');
 const latest=new Map<string,StoredTime>();
 for(const e of events){
  const saved=unpack(e),prior=latest.get(e.entityId);
  if(saved.row.previous!==(prior?.token??null)||(!prior&&e.action!=='timing.start'))conflict('Incomplete timing history. Totals withheld.');
  latest.set(e.entityId,saved);
 }
 const records=starts.map(s=>{
  const item=latest.get(s.entityId);
  if(!item||item.row.startedAt!==s.createdAt.toISOString()||item.row.worker!==s.actorId)conflict('Timing history mismatch.');
  return item;
 });
 const fileIds=[...new Set(records.flatMap(({row})=>[row.baseline.id,...row.proof.map(f=>f.id)]))];
 const memberIds=[...new Set(records.flatMap(({row})=>[row.worker,...(row.reviewer?[row.reviewer]:[]),
  ...[row.baseline,...row.proof].flatMap(f=>[f.uploadedById,f.reviewerId])]))];
 const tasks=await tx.obligation.findMany({where:{organizationId,id:{in:ids}},select:timingTask});
 const evidence=await tx.evidence.findMany({where:{organizationId,id:{in:fileIds}},select:{id:true,sha256:true,scanStatus:true,reviewStatus:true,reviewedAt:true,
  obligationId:true,reviewVersion:true,reviewerId:true,uploadedById:true}});
 const members=await tx.membership.findMany({where:{organizationId,userId:{in:memberIds}},select:{userId:true,role:true,user:{select:{email:true}}}});
 const completed=await tx.auditEvent.findMany({where:{organizationId,entityType:'Obligation',entityId:{in:ids},action:'work.completed'},
  orderBy:[{createdAt:'desc'},{id:'desc'}],distinct:['entityId'],select:{id:true,...selection}});
 const byTask=new Map(tasks.map(t=>[t.id,t])),byFile=new Map(evidence.map(f=>[f.id,f]));
 const roles=new Map(members.filter(m=>allowedEmail(m.user.email,process.env.REGPILOT_AI_ALLOWED_EMAILS)).map(m=>[m.userId,m.role]));
 const receipts=new Map(completed.map(e=>[e.entityId,verifiedCompletionEvent(c,e.entityId,e)]));
 return records.map(({row,token})=>{
  const task=byTask.get(row.taskId),receipt=receipts.get(row.taskId);
  const stale=!task||scopeHash(task)!==row.taskHash||!WRITER.includes(roles.get(row.worker)??'')||
   (row.reviewer&&!ADMIN.includes(roles.get(row.reviewer)??''))||
   [row.baseline,...row.proof].some(file=>{
    const v=byFile.get(file.id);
    return !v||!WRITER.includes(roles.get(file.uploadedById)??'')||!ADMIN.includes(roles.get(file.reviewerId)??'')||
     v.scanStatus!=='CLEAN'||v.reviewStatus!=='APPROVED'||!v.reviewedAt||v.reviewVersion!==file.reviewVersion||
     v.sha256!==file.sha256||v.reviewerId!==file.reviewerId||v.uploadedById!==file.uploadedById||
     (file.id!==row.baseline.id&&v.obligationId!==row.taskId);
   })||(row.completion&&(!receipt||receipt.proofHash!==row.completion||task.status!=='COMPLETE'||task.completionException||
     receipt.receipt.completedAt!==task.completedAt?.toISOString()));
  const status=row.status==='withdrawn'||row.status==='rejected'?row.status:stale?'stale' as const:
   task?.status==='COMPLETE'&&!row.completion?'needsCount' as const:row.status;
  return {taskId:row.taskId,title:row.title,category:row.category,status,start:row.startedAt,
   baselineSeconds:row.baselineSeconds,baselineEdits:row.baselineEdits,edits:row.edits,
   elapsedSeconds:Math.ceil((task?activeMs(row,task,new Date()):row.activeMs)/1000),
   receipt:status==='approved'?token:null};
 });
}
