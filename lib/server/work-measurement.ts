import {z} from 'zod';
import type {Prisma} from '@prisma/client';
import {mondayOf,workWeek,summariseWeek} from '../work-week';
import {workspaceSnapshot} from './workspace-snapshot';
import {transaction} from './workspace-transaction';
import {IntelligenceError} from './workspace-error';
import type {AuthorizedContext} from './authorization';
import {requireMember,ADMIN,WRITER} from './workspace-member';
import {reviewedFiles,verifyReviewedBytes,type ReviewedFile} from './reviewed-files';
import type {EvidenceObjectStore} from './evidence-storage';
import {startInTransaction} from './work-hub-service';
import {completionTaskRecord,savedCompletion} from './work-completion-service';
import {hashValue} from '../regulatory/intelligence';
import {appendTime,activeMs,noOverlap,scopeHash,conflict,lastTime,timeCohort,hash,timingTask,type TimeRow} from './time-records';

const taskId=z.uuid(),count=z.number().int().min(0).max(10000),notes=z.string().trim().min(20).max(600);
const inputSchema=z.discriminatedUnion('operation',[
 z.object({operation:z.literal('start'),taskId,updatedAt:z.iso.datetime(),method:notes,baselineSeconds:z.number().int().min(1).max(2592000),
  baselineEdits:count,fileId:z.uuid(),confirmed:z.literal(true)}).strict(),
 z.object({operation:z.enum(['pause','resume']),taskId,token:hash}).strict(),
 z.object({operation:z.literal('withdraw'),taskId,token:hash,reason:notes}).strict(),
 z.object({operation:z.literal('submit'),taskId,token:hash,edits:count,statement:notes,confirmed:z.literal(true)}).strict(),
 z.object({operation:z.literal('review'),taskId,token:hash,reason:notes,accept:z.boolean(),confirmed:z.literal(true)}).strict()
]);
type Tx=Prisma.TransactionClient;
const deny=():never=>{throw new IntelligenceError('You cannot perform this timing action.',403);};
async function getTask(tx:Tx,ctx:AuthorizedContext,id:string){
 const task=await tx.obligation.findFirst({where:{organizationId:ctx.organizationId,id},select:timingTask});
 if(!task)throw new IntelligenceError('Task unavailable.',404);
 return task;
}
export async function weeklyResults(ctx:AuthorizedContext,monday:string|null){
 const now=new Date(),current=mondayOf(now);
 let week;
 try{week=workWeek(monday??current);}catch{throw new IntelligenceError('Choose a valid Monday.');}
 if(week.monday>current)throw new IntelligenceError('Choose this week or an earlier week.');
 return workspaceSnapshot(ctx,async(tx,actor)=>{
  const team=ADMIN.includes(actor.role);
  const entries=await timeCohort(tx,ctx,week.from,week.until,team);
  const totals=summariseWeek(entries);
  const report={organizationId:ctx.organizationId,scope:team?'team':'mine',current,week:week.monday,previous:week.previous,
   next:week.next,sunday:week.sunday,entries,totals};
  return {...report,asOf:now.toISOString(),reportHash:hashValue(report)};
 });
}
export async function timePanel(ctx:AuthorizedContext,rawId:unknown){
 const id=taskId.parse(rawId);
 return workspaceSnapshot(ctx,async(tx,actor)=>{
  const task=await getTask(tx,ctx,id),item=await lastTime(tx,ctx,id);
  const admin=ADMIN.includes(actor.role),worker=item?.row.worker===ctx.userId,assigned=task.assigneeId===ctx.userId;
  if(!admin&&!worker&&!assigned)deny();
  const canStart=WRITER.includes(actor.role)&&assigned&&!item&&task.status==='OPEN';
  const options=canStart?await tx.evidence.findMany({where:{organizationId:ctx.organizationId,obligationId:{not:id},
   scanStatus:'CLEAN',reviewStatus:'APPROVED',reviewedAt:{not:null},reviewerId:{not:null},uploadedById:{not:null},
   NOT:{reviewerId:{equals:tx.evidence.fields.uploadedById}}},
   orderBy:[{reviewedAt:'desc'},{id:'asc'}],take:101,select:{id:true,filename:true,reviewVersion:true}}):[];
  const r=item?.row;
  return {taskId:id,organizationId:ctx.organizationId,canStart,options:options.slice(0,100),limited:options.length>100,
   updatedAt:task.updatedAt.toISOString(),complete:task.status==='COMPLETE',admin,worker:worker&&assigned,
   session:item&&r?{token:item.token,status:r.status,method:r.method,startedAt:r.startedAt,baselineSeconds:r.baselineSeconds,
    baselineEdits:r.baselineEdits,elapsedSeconds:Math.ceil(activeMs(r,task,new Date())/1000),
    changed:scopeHash(task)!==r.taskHash,baseline:{id:r.baseline.id,filename:r.baseline.filename},
    proof:r.proof.map(f=>({id:f.id,filename:f.filename})),statement:r.statement,edits:r.edits,
    reason:r.reason,canReview:admin&&!worker&&r.status==='review'}:null};
 });
}
export type WeeklyResults=Awaited<ReturnType<typeof weeklyResults>>;
export type TimePanel=Awaited<ReturnType<typeof timePanel>>;

async function proofFor(tx:Tx,ctx:AuthorizedContext,row:TimeRow){
 const task=await completionTaskRecord(tx,ctx,row.taskId);
 const saved=await savedCompletion(tx,ctx,task);
 if(!saved||task.completionException||saved.actorId!==row.worker||task.assigneeId!==row.worker||
    saved.receipt.task.assigneeId!==row.worker||Date.parse(saved.receipt.completedAt)<=Date.parse(row.startedAt))
  conflict('The original assignee must complete this task with a verified completion record.');
 const files=await reviewedFiles(tx,ctx.organizationId,saved.receipt.evidence.map(f=>f.id));
 if(files.some(f=>f.sha256===row.baseline.sha256||!saved.receipt.evidence.some(e=>e.id===f.id&&e.sha256===f.sha256&&e.reviewVersion===f.reviewVersion)))
   conflict('Check the completion evidence. It must be current and separate from the baseline.');
 const assigned=await tx.evidence.count({where:{organizationId:ctx.organizationId,obligationId:row.taskId,id:{in:files.map(f=>f.id)}}});
 if(assigned!==files.length)conflict('The completion files have moved.');
 return {files,completion:saved.proofHash};
}
export async function changeTime(ctx:AuthorizedContext,raw:unknown,store?:EvidenceObjectStore){
 const d=inputSchema.parse(raw),{organizationId,userId}=ctx;
 // Prevent slow object storage from occupying a writer slot. Bind files again before committing.
 async function prepare(tx:Tx):Promise<ReviewedFile[]>{
  const actor=await requireMember(tx,ctx,WRITER);
  const task=await getTask(tx,ctx,d.taskId),previous=await lastTime(tx,ctx,d.taskId);
  if(d.operation==='start'){
   if(task.assigneeId!==userId)deny();
   if(previous||task.status!=='OPEN'||task.updatedAt.toISOString()!==d.updatedAt)conflict('Refresh the task before measuring.');
   const baseline=await reviewedFiles(tx,organizationId,[d.fileId]);
   const other=await tx.evidence.findFirst({where:{id:d.fileId,organizationId,obligationId:{not:task.id}},select:{id:true}});
   if(!other)conflict('Choose a reviewed baseline from a separate task.');
   return baseline;
  }
  if(!previous||previous.token!==d.token)conflict('Timing changed. Refresh and check the saved result.');
  const r=previous.row,admin=ADMIN.includes(actor.role),mine=r.worker===userId;
  if(['approved','withdrawn','rejected'].includes(r.status))conflict('The comparison is already closed.');
  if(d.operation==='withdraw'){
   if(!admin&&!mine)deny();
   return [];
  }
  if(d.operation==='review'){
   if(!admin||mine||r.status!=='review')deny();
   if(!d.accept)return [];
   await requireMember(tx,{...ctx,userId:r.worker},WRITER);
  }else if(!mine||task.assigneeId!==userId||r.status==='review')deny();
  if(scopeHash(task)!==r.taskHash)conflict('The scope or owner changed. Withdraw this comparison.');
  if(d.operation==='pause'||d.operation==='resume'){
   if(task.status!=='IN_PROGRESS'||r.status!==(d.operation==='pause'?'running':'paused'))conflict('This timer cannot make that transition.');
   return [];
  }
  const baseline=await reviewedFiles(tx,organizationId,[r.baseline.id]);
  if(hashValue(baseline[0])!==hashValue(r.baseline))conflict('The reference file changed after timing started.');
  const proof=await proofFor(tx,ctx,r);
  if(d.operation==='review'&&(r.completion!==proof.completion||hashValue(r.proof)!==hashValue(proof.files)))
   conflict('The completion record changed. Do not approve this comparison.');
  return [...baseline,...proof.files];
 }
 let verified:ReviewedFile[]|undefined;
 if(d.operation==='start'||(d.operation==='review'&&d.accept)){
  verified=await transaction(ctx,prepare);
  await verifyReviewedBytes(ctx,verified,store);
 }
 return transaction(ctx,async tx=>{
  const files=await prepare(tx);
  if(verified&&hashValue(files)!==hashValue(verified))conflict('Evidence changed during the check.');
  const task=await getTask(tx,ctx,d.taskId);
  if(d.operation==='start'||d.operation==='resume')await noOverlap(tx,ctx);
  if(d.operation==='start'){
   await startInTransaction(tx,ctx,{id:task.id,updatedAt:d.updatedAt});
   const at=new Date().toISOString();
   return appendTime(tx,ctx,'start',{taskId:task.id,title:task.title,category:task.category,taskHash:scopeHash(task),worker:userId,
    method:d.method,baseline:files[0],baselineSeconds:d.baselineSeconds,baselineEdits:d.baselineEdits,at,startedAt:at,
    activeMs:0,status:'running',edits:null,statement:'',reviewer:null,reason:'',proof:[],completion:null,previous:null});
  }
  const {row:r,token}=(await lastTime(tx,ctx,d.taskId))!;
  const now=new Date(Math.max(Date.now(),Date.parse(r.at)+1));
  const next:TimeRow={...r,previous:token,at:now.toISOString(),activeMs:activeMs(r,task,now)};
  if(d.operation==='withdraw'){next.status='withdrawn';next.reason=d.reason;}
  if(d.operation==='pause')next.status='paused';
  if(d.operation==='resume')next.status='running';
  if(d.operation==='submit'){
   if(next.activeMs<1000)conflict('Less than one recorded second. Withdraw this comparison.');
   next.status='review';next.edits=d.edits;next.statement=d.statement;
   next.proof=files.slice(1);next.completion=(await proofFor(tx,ctx,r)).completion;
  }
  if(d.operation==='review'){
   next.status=d.accept?'approved':'rejected';next.reason=d.reason;next.reviewer=userId;
  }
  return appendTime(tx,ctx,d.operation,next);
 });
}
