import type {MonitorCheck} from './monitor-check';
import {workspaceSnapshot} from './workspace-snapshot';
import {officeTaskKey} from './outlook-tasks';
import {officeRegistration} from './desk-config';
import type {DeskQuery} from "../work-desk";
import {reviewScope} from './review-capacity';
import {Prisma} from '@prisma/client';
import {randomUUID} from 'node:crypto';
import {db} from './db';
import type {AuthorizedContext} from './authorization';
import {requireMember,ADMIN,WRITER} from './workspace-member';
import {transaction} from './workspace-transaction';
import {IntelligenceError} from './workspace-error';
import {hashValue} from '../regulatory/intelligence';
import {taskObservations} from './connector-task-observations';
import {currentAssessment} from './assurance-service';
import {completionContext,completionTaskRecord} from './work-completion-service';
import {WORK_PAGE_SIZE,parseWorkPlan,parseWorkStart,parseWorkCreate,planningBlock,taskWorkflow,workUuid,type WorkQuery,type WorkProgress} from '../work-hub.mjs';

const taskSelect=(organizationId:string)=>({id:true,title:true,category:true,ownerName:true,assigneeId:true,dueDate:true,status:true,updatedAt:true,originKey:true,controlId:true,connectorId:true,
 assignee:{select:{id:true,email:true}},managedControl:{select:{id:true,title:true,enabled:true}},
 changeAction:{select:{id:true,responseId:true,status:true}},auditRequest:{select:{id:true}},accessItem:{select:{id:true}},
 _count:{select:{evidence:{where:{organizationId}},intelligenceDecisions:{where:{organizationId,decision:'ACCEPTED'}}}},evidence:{where:{organizationId,scanStatus:'CLEAN',reviewStatus:'PENDING_REVIEW'},take:1,select:{id:true}}
} satisfies Prisma.ObligationSelect);
function dayWindow(now:Date){const day=new Date(now.toISOString().slice(0,10)+'T00:00:00.000Z');return {day,week:new Date(day.getTime()+7*86400000)};}
function reviewWhere(ctx:AuthorizedContext,isAdmin:boolean):Prisma.ObligationWhereInput {
 const files:Prisma.EvidenceWhereInput={organizationId:ctx.organizationId,scanStatus:'CLEAN',reviewStatus:'PENDING_REVIEW'};
 const assessments:Prisma.AssuranceAssessmentWhereInput={organizationId:ctx.organizationId,status:'DRAFT'};
 if(isAdmin){
  files.OR=[{uploadedById:{not:ctx.userId}},{uploadedById:null}];
  assessments.createdById={not:ctx.userId};
  assessments.NOT={evidenceManifest:{array_contains:[{uploadedById:ctx.userId}]}};
 }
 // A draft is outstanding review work even when its context has become stale. Opening it
 // checks currentness; dropping it from this queue would hide the unresolved decision.
 return {OR:[{evidence:{some:files}},{assuranceAssessments:{some:assessments}}]};
}
function inboxWhere(ctx:AuthorizedContext,query:WorkQuery,now:Date,reviews:Prisma.ObligationWhereInput,sourceScope:Prisma.ObligationWhereInput):Prisma.ObligationWhereInput {
 const {day}=dayWindow(now);
 const base:Prisma.ObligationWhereInput={organizationId:ctx.organizationId,status:query.view==='complete'?'COMPLETE':{not:'COMPLETE'}};
 if(query.view==='sources')Object.assign(base,sourceScope);
 if(query.view==='mine')base.assigneeId=ctx.userId;
 if(query.view==='unassigned')base.assigneeId=null;
 if(query.view==='overdue')base.dueDate={lt:day};
 if(query.view==='review'){
  delete base.status;
  base.AND=[reviews];
 }
 if(query.q)base.OR=[{title:{contains:query.q,mode:'insensitive'}},{category:{contains:query.q,mode:'insensitive'}},{ownerName:{contains:query.q,mode:'insensitive'}}];
 return base;
}
type ProgressRow={taskId:string;pendingFiles:boolean;reviewableFiles:boolean;latestId:string|null;latestStatus:string|null;latestIndependent:boolean|null;reviewId:string|null;reviewStatus:string|null};
/** One bounded page query. Each task contributes only flags and its exact latest/pending IDs;
 * no manifests, stored document content or storage keys enter the inbox projection. */
async function progressRows(tx:Prisma.TransactionClient,ctx:AuthorizedContext,ids:string[],isAdmin:boolean){
 if(!ids.length)return new Map<string,ProgressRow>();
 if(ids.length>WORK_PAGE_SIZE)throw new IntelligenceError('The work projection exceeds its page limit',400);
 const ownUpload=JSON.stringify([{uploadedById:ctx.userId}]);
 const rows=await tx.$queryRaw<ProgressRow[]>(Prisma.sql`
  SELECT o.id::text AS "taskId",f."pendingFiles",f."reviewableFiles",
    a.id::text AS "latestId",a.status AS "latestStatus",
    (a."createdById"<>${ctx.userId}::uuid AND NOT a."evidenceManifest" @> ${ownUpload}::jsonb) AS "latestIndependent",
    r.id::text AS "reviewId",r.status AS "reviewStatus"
  FROM "Obligation" o
  LEFT JOIN LATERAL (
   SELECT COALESCE(bool_or(e."scanStatus"='CLEAN' AND e."reviewStatus"='PENDING_REVIEW'),false) AS "pendingFiles",
    COALESCE(bool_or(e."scanStatus"='CLEAN' AND e."reviewStatus"='PENDING_REVIEW' AND (NOT ${isAdmin} OR e."uploadedById" IS NULL OR e."uploadedById"<>${ctx.userId}::uuid)),false) AS "reviewableFiles"
   FROM "Evidence" e WHERE e."organizationId"=o."organizationId" AND e."obligationId"=o.id
  ) f ON true
  LEFT JOIN LATERAL (
   SELECT s.id,s.status,s."createdById",s."evidenceManifest" FROM "AssuranceAssessment" s
   WHERE s."organizationId"=o."organizationId" AND s."obligationId"=o.id
   ORDER BY s."createdAt" DESC,s.id DESC LIMIT 1
  ) a ON true
  LEFT JOIN LATERAL (
   SELECT s.id,s.status FROM "AssuranceAssessment" s
   WHERE s."organizationId"=o."organizationId" AND s."obligationId"=o.id AND s.status='DRAFT'
    AND (NOT ${isAdmin} OR (s."createdById"<>${ctx.userId}::uuid AND NOT s."evidenceManifest" @> ${ownUpload}::jsonb))
   ORDER BY s."createdAt" DESC,s.id DESC LIMIT 1
  ) r ON true
  WHERE o."organizationId"=${ctx.organizationId}::uuid AND o.id IN (${Prisma.join(ids.map(id=>Prisma.sql`${id}::uuid`))})`);
 return new Map(rows.map(row=>[row.taskId,row]));
}
function progressFor(task:{originKey:string|null;_count:{evidence:number;intelligenceDecisions:number}},row:ProgressRow,role:string):WorkProgress {
 const isAdmin=ADMIN.includes(role),assessmentId=row.reviewId||row.latestId;
 return {role,evidenceCount:task._count.evidence,pendingFiles:row.pendingFiles,reviewableFiles:row.reviewableFiles,
  sourceLinked:task._count.intelligenceDecisions>0,sourceMissing:!!task.originKey&&!task._count.intelligenceDecisions,
  assessment:assessmentId?{id:assessmentId,status:(row.reviewId?row.reviewStatus:row.latestStatus)||'UNAVAILABLE',independent:isAdmin&&(!!row.reviewId||row.latestIndependent===true),current:null,reason:null}:null};
}
/** Full-list counts and server pagination; no first-100-record approximation. */
export async function workInbox(ctx:AuthorizedContext,query:WorkQuery,now=new Date(),desk?:DeskQuery) {
 return workspaceSnapshot(ctx,async (tx,actor)=>{
  const {day}=dayWindow(now);
  const isAdmin=ADMIN.includes(actor.role);
  // Review belongs to its file/assessment. Closing a task does not dispose of a pending review.
  const sourceScope:Prisma.ObligationWhereInput={category:'Automated evidence follow-up',connectorId:{not:null},...(isAdmin?{}:{assigneeId:ctx.userId})};
  const reviews=reviewWhere(ctx,isAdmin),where=inboxWhere(ctx,query,now,reviews,sourceScope);
  const scope={organizationId:ctx.organizationId},open={...scope,status:{not:'COMPLETE' as const}};
  // Calendar totals cover every open task, independently of search and pagination.
  let calendar:Record<string,number>|null=null;
  let extraCounts:{gaps?:number;horizon?:number}={};
  if(desk){
   const gaps:Prisma.ObligationWhereInput={...open,evidence:{none:{
    ...scope,scanStatus:'CLEAN',reviewStatus:'APPROVED',reviewedAt:{not:null},
    uploadedById:{not:null},reviewerId:{not:null},NOT:{reviewerId:{equals:tx.evidence.fields.uploadedById}}
   }}};
   const horizon:Prisma.ObligationWhereInput={...open,...reviewScope(ctx.organizationId)};
   // Keep the search OR separate from the horizon OR. Missing proof is a review prompt only.
   if(desk.queue)where.AND=[desk.queue==='gaps'?gaps:horizon];
   extraCounts={gaps:await tx.obligation.count({where:gaps}),horizon:await tx.obligation.count({where:horizon})};
   const start=new Date(desk.month+'-01T00:00:00Z'),end=new Date(start);
   end.setUTCMonth(end.getUTCMonth()+1);
   const groups=await tx.obligation.groupBy({by:['dueDate'],where:{...open,dueDate:{gte:start,lt:end}},_count:{_all:true}});
   calendar=Object.fromEntries(groups.map(g=>[g.dueDate.toISOString().slice(0,10),g._count._all]));
   if(desk.day)where.dueDate=new Date(desk.day+'T00:00:00Z');
   if(desk.ids!==null){where.id={in:desk.ids};delete where.status;}
   if(desk.files){
    delete where.status;
    where.evidence={some:{...scope}};
    if(query.q)where.OR?.push({evidence:{some:{...scope,filename:{contains:query.q,mode:'insensitive'}}}});
   }
  }
  const [total,allOpen,mine,overdue,unassigned,review,sources,complete,members]=await Promise.all([
   tx.obligation.count({where}),tx.obligation.count({where:open}),tx.obligation.count({where:{...open,assigneeId:ctx.userId}}),
   tx.obligation.count({where:{...open,dueDate:{lt:day}}}),tx.obligation.count({where:{...open,assigneeId:null}}),
   tx.obligation.count({where:{...scope,...reviews}}),
   tx.obligation.count({where:{...open,...sourceScope}}),
   tx.obligation.count({where:{...scope,status:'COMPLETE'}}),
   tx.membership.findMany({where:{...scope,role:{in:['OWNER','ADMIN','EDITOR']}},orderBy:{userId:'asc'},take:201,select:{role:true,user:{select:{id:true,email:true}}}})
  ]);
  const pages=Math.max(1,Math.ceil(total/WORK_PAGE_SIZE)),page=Math.min(query.page,pages);
  const rows=await tx.obligation.findMany({where,orderBy:desk?.recent?[{updatedAt:'desc'},{id:'asc'}]:[{dueDate:'asc'},{id:'asc'}],skip:(page-1)*WORK_PAGE_SIZE,take:WORK_PAGE_SIZE,select:taskSelect(ctx.organizationId)});
  const progress=await progressRows(tx,ctx,rows.map(task=>task.id),isAdmin);
  const items=rows.map(({evidence,...task})=>{
   const safeTask={...task,changeAction:isAdmin||task.assigneeId===ctx.userId?task.changeAction:null};
   const observed=progress.get(task.id)!;
   return {...safeTask,evidenceToReview:evidence.length>0,reviewKinds:{files:observed.reviewableFiles,assessments:!!observed.reviewId},planningBlocked:planningBlock(task),canPlan:isAdmin&&!planningBlock(task),workflow:taskWorkflow(safeTask,ctx.organizationId,progressFor(task,observed,actor.role))};
  });
  return {...(calendar?{calendar}:{}),organizationId:ctx.organizationId,actorId:ctx.userId,role:actor.role,items,total,page,pages,pageSize:WORK_PAGE_SIZE,query:{...query,page},
   counts:{open:allOpen,mine,overdue,unassigned,review,sources,complete,...extraCounts},members:members.slice(0,200),membersLimited:members.length>200,generatedAt:now.toISOString()};
 });
}
/** Select metadata explicitly: storage keys, bytes, raw AI output and provider secrets never enter this response. */
export async function workTask(ctx:AuthorizedContext,id:string) {
 if(!workUuid(id))throw new IntelligenceError('Invalid task identifier',400);
 return db.$transaction(async tx=>{
  const actor=await requireMember(tx,ctx);
  const record=await tx.obligation.findFirst({where:{id,organizationId:ctx.organizationId},select:{...taskSelect(ctx.organizationId),notes:true,sourceUrl:true,sourceCheckedAt:true,createdAt:true,completedAt:true,completionException:true,completionRationale:true,
   evidence:{where:{organizationId:ctx.organizationId},orderBy:[{createdAt:'desc'},{id:'desc'}],take:51,select:{id:true,filename:true,scanStatus:true,reviewStatus:true,reviewVersion:true,uploadedById:true,createdAt:true,reviewedAt:true}},
   assuranceAssessments:{where:{organizationId:ctx.organizationId},orderBy:{createdAt:'desc'},take:10,select:{id:true,status:true,validUntil:true,createdAt:true}},
   intelligenceDecisions:{where:{organizationId:ctx.organizationId},orderBy:{createdAt:'desc'},take:10,select:{id:true,decision:true,createdAt:true,run:{select:{snapshot:{select:{id:true,title:true,url:true,sourceId:true,lastCheckedAt:true,version:true}}}}}}
  }});
  if(!record)throw new IntelligenceError('Task not found',404);
  const integrationReceipts=ADMIN.includes(actor.role)&&record.category==='Customer integration follow-up'
   ?await tx.customerApiObservation.findMany({where:{organizationId:ctx.organizationId,followUpTaskId:id},select:{id:true,externalId:true,partnerRevision:true},orderBy:{id:'asc'},take:20}):[];
  const history=await tx.auditEvent.findMany({where:{organizationId:ctx.organizationId,entityType:'Obligation',entityId:id},orderBy:[{createdAt:'desc'},{id:'desc'}],take:31,select:{id:true,action:true,createdAt:true}});
  // Reverse treatment links are navigation only. Keep the company scope on both
  // records and project no review context, evidence manifests or stored content.
  const riskLinks=await tx.riskTreatment.findMany({where:{organizationId:ctx.organizationId,obligationId:id,risk:{organizationId:ctx.organizationId}},orderBy:[{createdAt:'desc'},{id:'desc'}],take:11,
   select:{risk:{select:{id:true,title:true,status:true}}}});
  const relatedRisks=riskLinks.slice(0,10).map(({risk})=>({...risk,href:'/team/risks?'+new URLSearchParams({organizationId:ctx.organizationId,riskId:risk.id})}));
  const qualityLinks=await tx.qualityAction.findMany({where:{organizationId:ctx.organizationId,obligationId:id,qualityCase:{organizationId:ctx.organizationId}},orderBy:[{createdAt:'desc'},{id:'desc'}],take:11,
   select:{id:true,cycle:true,kind:true,qualityCase:{select:{id:true,title:true,status:true,cycle:true}}}});
  const relatedQualityCases=qualityLinks.slice(0,10).map(({id:actionId,cycle,kind,qualityCase})=>({id:qualityCase.id,title:qualityCase.title,status:qualityCase.status,actionId,actionKind:kind,actionCycle:cycle,currentCycle:qualityCase.cycle,href:'/team/quality?'+new URLSearchParams({organizationId:ctx.organizationId,caseId:qualityCase.id})}));
  const isAdmin=ADMIN.includes(actor.role),{evidence,...task}=record;
  const sourceObservations=(isAdmin||task.assigneeId===ctx.userId)&&task.category==='Automated evidence follow-up'&&task.connectorId&&task.controlId
   ?await taskObservations(tx,{organizationId:ctx.organizationId,id,controlId:task.controlId,connectorId:task.connectorId}):null;
  const safeTask={...task,changeAction:isAdmin||task.assigneeId===ctx.userId?task.changeAction:null};
  let monitor:MonitorCheck|null=null;
  const observed=(await progressRows(tx,ctx,[id],isAdmin)).get(id)!,progress=progressFor(task,observed,actor.role);
  if(!task.changeAction&&!task.auditRequest&&!task.accessItem&&task.status!=='COMPLETE'){
   const proofTask=await completionTaskRecord(tx,ctx,id),proof=await completionContext(tx,ctx,proofTask,actor.role);
   if(sourceObservations)monitor=proof.monitor;
   progress.completion={checked:true,ready:proof.blockers.length===0&&proof.evidence.length>0,blockers:proof.blockers};
  }
  if(progress.assessment){
   const assessment=await tx.assuranceAssessment.findFirst({where:{id:progress.assessment.id,organizationId:ctx.organizationId,obligationId:id}});
   if(assessment&&['DRAFT','ACCEPTED'].includes(assessment.status)){
    const checked=await currentAssessment(tx,ctx.organizationId,assessment);
    progress.assessment.current=checked.valid;progress.assessment.reason=checked.reason;
   }else if(!assessment){progress.assessment.current=false;progress.assessment.reason='The saved assessment is unavailable. Refresh its task context.';}
  }
  const timed=(isAdmin||task.assigneeId===ctx.userId)&&!!await tx.auditEvent.findFirst({where:{
    organizationId:ctx.organizationId,entityType:'TaskTimeComparison',entityId:id,action:'timing.start'
  },select:{id:true}});
  return {timed,sourceObservations,monitor:monitor?{
    state:monitor.state,title:monitor.title,message:monitor.message,failed:monitor.failed,unknown:monitor.unknown,total:monitor.total,
    capturedAt:monitor.capturedAt,expiresAt:monitor.expiresAt,findings:monitor.findings,request:isAdmin?monitor.request:null
   }:null,integrationReceipts,organizationId:ctx.organizationId,task:{...safeTask,evidence:evidence.slice(0,50).map(({uploadedById,...f})=>({
    ...f,canReview:isAdmin&&!!uploadedById&&uploadedById!==ctx.userId&&f.scanStatus==='CLEAN'&&f.reviewStatus==='PENDING_REVIEW'
   }))},evidenceLimited:evidence.length>50,history:history.slice(0,30),historyLimited:history.length>30,
   relatedRisks,relatedRisksLimited:riskLinks.length>10,
   relatedQualityCases,relatedQualityCasesLimited:qualityLinks.length>10,
   reviewKinds:{files:observed.reviewableFiles,assessments:!!observed.reviewId},planningBlocked:planningBlock(task),canPlan:isAdmin&&!planningBlock(task),canStart:WRITER.includes(actor.role)&&task.status==='OPEN'&&!planningBlock(task),workflow:taskWorkflow(safeTask,ctx.organizationId,progress)};
 },{isolationLevel:'RepeatableRead',timeout:12000});
}
/** Preview and apply use the same revalidated plan. Apply is atomic and never changes approval/completion. */
export async function planWork(ctx:AuthorizedContext,input:unknown,apply=false) {
 const plan=parseWorkPlan(input);
 return transaction(ctx,async tx=>{
  await requireMember(tx,ctx,ADMIN);
  const tasks=await tx.obligation.findMany({where:{organizationId:ctx.organizationId,id:{in:plan.items.map(x=>x.id)}},orderBy:{id:'asc'},select:taskSelect(ctx.organizationId)});
  if(tasks.length!==plan.items.length)throw new IntelligenceError('Some selected tasks are no longer available. Refresh the list.',409);
  for(const task of tasks){
   if(task.updatedAt.toISOString()!==plan.items.find(x=>x.id===task.id)?.updatedAt)throw new IntelligenceError('A selected task changed. Refresh the list and preview again.',409);
   const blocked=planningBlock(task);if(blocked)throw new IntelligenceError(blocked,409);
  }
  let assigneeEmail:string|null=null;
  if(plan.changes.assigneeId){
   try{assigneeEmail=(await requireMember(tx,{...ctx,userId:plan.changes.assigneeId},WRITER)).email;}
   catch(error){if(error instanceof IntelligenceError)throw new IntelligenceError('The assignee must still be an approved editor or administrator in this organisation.',409);throw error;}
  }
  const items=tasks.map(task=>({id:task.id,title:task.title,updatedAt:task.updatedAt.toISOString(),
   before:{assigneeId:task.assigneeId,ownerName:task.ownerName,dueDate:task.dueDate.toISOString().slice(0,10)},
   after:{assigneeId:plan.changes.assigneeId===undefined?task.assigneeId:plan.changes.assigneeId,ownerName:plan.changes.assigneeId===undefined?task.ownerName:assigneeEmail||'Unassigned',dueDate:plan.changes.dueDate||task.dueDate.toISOString().slice(0,10)}
  }));
  const token=hashValue({organizationId:ctx.organizationId,actorId:ctx.userId,items,changes:plan.changes,reason:plan.reason});
  if(!apply)return {token,items,reason:plan.reason,applied:0,batchId:null as string|null};
  if(plan.token!==token)throw new IntelligenceError('The change preview is stale or belongs to another session. Preview again.',409);
  const batchId=randomUUID();
  for(const item of items){
   const updated=await tx.obligation.updateMany({where:{id:item.id,organizationId:ctx.organizationId,updatedAt:new Date(item.updatedAt)},data:{
    ...(plan.changes.assigneeId!==undefined?{assigneeId:item.after.assigneeId,ownerName:item.after.ownerName}:{}),
    ...(plan.changes.dueDate?{dueDate:new Date(item.after.dueDate+'T00:00:00.000Z')}:{})
   }});
   if(updated.count!==1)throw new IntelligenceError('A task changed during planning. No changes were saved; refresh and preview again.',409);
   await tx.auditEvent.create({data:{organizationId:ctx.organizationId,actorId:ctx.userId,entityType:'Obligation',entityId:item.id,action:'work.plan_applied',details:{batchId,reason:plan.reason,before:item.before,after:item.after}}});
  }
  return {token,items,reason:plan.reason,applied:items.length,batchId};
 });
}

export async function startWork(ctx:AuthorizedContext,input:unknown) {
 const requested=parseWorkStart(input);
 return transaction(ctx,tx=>startInTransaction(tx,ctx,requested));
}

export async function startInTransaction(tx:Prisma.TransactionClient,ctx:AuthorizedContext,requested:{id:string;updatedAt:string}) {
  await requireMember(tx,ctx,WRITER);
  const task=await tx.obligation.findFirst({where:{id:requested.id,organizationId:ctx.organizationId},select:taskSelect(ctx.organizationId)});
  if(!task)throw new IntelligenceError('Task not found',404);
  if(task.updatedAt.toISOString()!==requested.updatedAt||task.status!=='OPEN')throw new IntelligenceError('The task changed. Refresh its context before starting it.',409);
  const blocked=planningBlock(task);if(blocked)throw new IntelligenceError(blocked,409);
  const result=await tx.obligation.updateMany({where:{id:task.id,organizationId:ctx.organizationId,updatedAt:task.updatedAt,status:'OPEN'},data:{status:'IN_PROGRESS'}});
  if(result.count!==1)throw new IntelligenceError('The task changed. No update was saved.',409);
  await tx.auditEvent.create({data:{organizationId:ctx.organizationId,actorId:ctx.userId,entityType:'Obligation',entityId:task.id,action:'obligation.status_changed',details:{from:'OPEN',to:'IN_PROGRESS',via:'work_hub'}}});
  return {id:task.id,status:'IN_PROGRESS'};
}

export async function createWork(ctx:AuthorizedContext,input:unknown,office?:unknown) {
 const task=parseWorkCreate(input);
 return transaction(ctx,async tx=>{
  await requireMember(tx,ctx,WRITER);
  let automationKey:string|null=null;
  if(office!==undefined){
   if(!officeRegistration(ctx.organizationId))throw new IntelligenceError('Microsoft imports are disabled for this organisation.',403);
   automationKey=officeTaskKey(office,ctx.organizationId);
   const prior=await tx.obligation.findUnique({where:{organizationId_automationKey:{organizationId:ctx.organizationId,automationKey}},select:{id:true,title:true}});
   if(prior)return {...prior,reused:true};
  }
  let assignee;
  try{assignee=await requireMember(tx,{...ctx,userId:task.assigneeId},WRITER);}
  catch(error){if(error instanceof IntelligenceError)throw new IntelligenceError('Choose a current approved workspace assignee.',409);throw error;}
  const created=await tx.obligation.create({data:{organizationId:ctx.organizationId,automationKey,title:task.title,category:task.category,notes:task.notes,assigneeId:task.assigneeId,ownerName:assignee.email,dueDate:new Date(task.dueDate+'T00:00:00.000Z')},select:{id:true,title:true}});
  await tx.auditEvent.create({data:{organizationId:ctx.organizationId,actorId:ctx.userId,entityType:'Obligation',entityId:created.id,action:'obligation.created',details:{title:task.title,assigneeId:task.assigneeId,dueDate:task.dueDate,via:automationKey?'microsoft_user_selection':'work_hub'}}});
  return created;
 });
}
