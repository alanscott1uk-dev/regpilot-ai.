import {workspaceSnapshot} from './workspace-snapshot';
import {z} from 'zod';
import type {Prisma,RegulatorySnapshot} from '@prisma/client';
import {ENGINE_VERSION,hashValue,type Analysis,type Candidate} from '../regulatory/intelligence';
import {SEMANTIC_ENGINE_VERSION} from '../regulatory/semantic';
import {sourceTextHash} from '../regulatory/source-fingerprint.mjs';
import {officialSourceUrl} from '../regulatory-sources.mjs';
import type {ProgrammeResult} from '../programme/import';
import {resolveWorkspaceSource} from './publication-catalogue';
import {ADMIN,WRITER,requireMember,readMember} from './workspace-member';
import {createIntelligenceRun,decideCandidate,IntelligenceError} from './intelligence-service';
import {impactInTransaction} from './review-impact';
import {futureDate,reviewedFiles,verifyReviewedBytes} from './reviewed-files';
import type {AuthorizedContext} from './authorization';
import type {EvidenceObjectStore} from './evidence-storage';

type Tx=Prisma.TransactionClient;
const digest=z.string().regex(/^[a-f0-9]{64}$/);
const reference=z.object({runId:z.uuid(),key:digest,controlId:z.uuid().optional()}).strict();
const approval=reference.extend({
 controlId:z.uuid(),planHash:digest,title:z.string().trim().min(8).max(160),action:z.string().trim().min(30).max(500),
 dueDate:z.iso.date(),assigneeId:z.uuid(),rationale:z.string().trim().min(40).max(800),
 evidenceIds:z.array(z.uuid()).max(8).refine(ids=>new Set(ids).size===ids.length),confirmed:z.literal(true)
});
const engines=[ENGINE_VERSION,SEMANTIC_ENGINE_VERSION];
function conflict(message:string):never{throw new IntelligenceError(message,409);}
function fresh(s:RegulatorySnapshot){
 try{
 const age=Date.now()-s.lastCheckedAt.getTime();
 return s.reviewStatus==='REVIEWED'&&s.reviewedAt&&s.reviewerId&&s.reviewerId!==s.capturedById&&
  age>=-300000&&age<=7*86400000&&s.bodyText.length<=20000&&sourceTextHash(s.bodyText)===s.contentHash;
 }catch{return false;}
}
function grounded(c:Candidate,s:RegulatorySnapshot,engine:string){
 const i=c.interpretation;
 if(!!i!==(engine===SEMANTIC_ENGINE_VERSION)||c.key!==hashValue({sourceId:s.sourceId,quote:c.quote}))return false;
 if(i&&i.meaningVerified!==false)return false;
 return [c,...(i?[i.context,...i.conditions,...i.dates,...i.exceptions]:[])].every(a=>
  Number.isInteger(a.start)&&Number.isInteger(a.end)&&a.start>=0&&a.end>a.start&&a.end<=s.bodyText.length&&s.bodyText.slice(a.start,a.end)===a.quote);
}

// Opening My Day is read-only. Reuse saved analyses and never start a billable model call.
export async function pendingActions(ctx:AuthorizedContext){
 return workspaceSnapshot(ctx,async tx=>{
  const {organizationId}=ctx;
  const profile=await tx.businessProfile.findUnique({where:{organizationId},select:{version:true}});
  if(!profile)return {organizationId,items:[],limited:false,held:0,profile:false,own:0,examined:0,ready:[]};
  const runs=await tx.intelligenceRun.findMany({where:{organizationId,profileVersion:profile.version,engineVersion:{in:engines}},
   include:{snapshot:true},orderBy:[{createdAt:'desc'},{id:'desc'}],take:31});
  const window=runs.slice(0,30);
  const latest=await tx.$queryRaw<{id:string}[]>`SELECT DISTINCT ON ("sourceId") id FROM "RegulatorySnapshot"
   WHERE "organizationId"=${organizationId}::uuid ORDER BY "sourceId","firstCapturedAt" DESC,id DESC`;
  const uncovered=await tx.regulatorySnapshot.findMany({where:{organizationId,id:{in:latest.map(r=>r.id)},
   reviewStatus:'REVIEWED',lastCheckedAt:{gte:new Date(Date.now()-7*86400000)},
   intelligenceRuns:{none:{profileVersion:profile.version,engineVersion:{in:engines}}}},
   orderBy:[{lastCheckedAt:'desc'},{id:'desc'}],take:6});
  const ready=[];
  for(const s of uncovered.slice(0,5)){
   if(!fresh(s))continue;
   const source=await resolveWorkspaceSource(tx,organizationId,s.sourceId);
   if(source&&officialSourceUrl(source)===s.url)ready.push({snapshotId:s.id,title:s.title,version:s.version,
    profileVersion:profile.version,sourceHash:s.contentHash});
  }
  const themes=await tx.managedControl.findMany({where:{organizationId,enabled:true,programmeImport:{status:'ACCEPTED'}},
   select:{theme:true},distinct:['theme']});
  const decisions=await tx.intelligenceDecision.findMany({where:{organizationId,run:{snapshotId:{in:window.map(r=>r.snapshotId)},profileVersion:profile.version}},
   select:{candidateKey:true,run:{select:{snapshotId:true}}}});
  const closed=new Set(decisions.map(d=>d.run.snapshotId+d.candidateKey));
  let held=0,own=0,limited=runs.length>30;
  type Item={runId:string;key:string;source:string;quote:string;ai:boolean;changed:boolean;first:boolean;themes:string[]};
  const queue=new Map<string,Item>();
  for(const run of window){
   const s=run.snapshot,analysis=run.result as unknown as Analysis;
   const source=await resolveWorkspaceSource(tx,organizationId,s.sourceId);
   if(!source||officialSourceUrl(source)!==s.url||!latest.some(r=>r.id===s.id)||!fresh(s)||
      hashValue(run.result)!==run.resultHash||analysis.engineVersion!==run.engineVersion){held++;continue;}
   if(run.createdById===ctx.userId){own++;continue;}
   limited ||= analysis.candidateLimitReached;
   for(const c of analysis.candidates){
    if(closed.has(s.id+c.key)||!grounded(c,s,run.engineVersion))continue;
    const links=c.mappings.filter(m=>themes.some(t=>t.theme===m.id)).map(m=>m.title);
    if(!links.length||queue.get(c.key)?.ai)continue;
    queue.set(c.key,{runId:run.id,key:c.key,source:s.title,quote:c.quote.slice(0,200),ai:!!c.interpretation,
     changed:c.change==='added-or-reworded',first:c.priority==='review-first',themes:links});
   }
  }
  const tasks=await tx.obligation.findMany({where:{organizationId,originKey:{in:[...queue.keys()]}},select:{originKey:true}});
  for(const t of tasks)if(t.originKey)queue.delete(t.originKey);
  const items=[...queue.values()].sort((a,b)=>Number(b.changed)-Number(a.changed)||Number(b.first)-Number(a.first));
  return {organizationId,ready,items:items.slice(0,20),limited:limited||items.length>20||uncovered.length>5,held,own,examined:window.length,profile:true};
 },ADMIN);
}

const prepare=z.object({prepare:z.literal(true),snapshotId:z.uuid(),version:z.number().int().positive(),
 profileVersion:z.number().int().positive(),sourceHash:digest}).strict();
export async function prepareAction(ctx:AuthorizedContext,input:unknown){
 const d=prepare.parse(input);
 const {organizationId}=ctx;
 const result=await createIntelligenceRun(ctx,d.snapshotId,async tx=>{
  await requireMember(tx,ctx,ADMIN);
  const s=await tx.regulatorySnapshot.findFirst({where:{organizationId,id:d.snapshotId,version:d.version,contentHash:d.sourceHash}});
  if(!s||!fresh(s))conflict('The saved excerpt changed or needs review. Refresh My day.');
  const latest=await tx.regulatorySnapshot.findFirst({where:{organizationId,sourceId:s.sourceId},
   orderBy:[{firstCapturedAt:'desc'},{id:'desc'}],select:{id:true}});
  const profile=await tx.businessProfile.findUnique({where:{organizationId},select:{version:true}});
  const source=await resolveWorkspaceSource(tx,organizationId,s.sourceId);
  if(latest?.id!==s.id||profile?.version!==d.profileVersion||!source||officialSourceUrl(source)!==s.url)
    conflict('Source or profile changed. Refresh My day.');
 });
 return {organizationId,...result};
}

// Prefer the exact documents cited by this control over unrelated files from the same import.
async function support(tx:Tx,organizationId:string,controlId:string,taskIds:string[]){
 const control=await tx.managedControl.findFirstOrThrow({where:{organizationId,id:controlId},include:{programmeImport:true}});
 const imp=control.programmeImport;
 if(imp.result&&hashValue(imp.result)!==imp.resultHash)conflict('The control import failed verification. Review the programme before proceeding.');
 const proposal=(imp.result as unknown as ProgrammeResult|null)?.controls.find(p=>p.key===control.proposalKey&&p.theme===control.theme);
 const manifest=z.array(z.object({id:z.uuid(),sha256:digest,reviewVersion:z.number().int()})).safeParse(imp.evidenceManifest);
 const citations=proposal?.citations??[];
 const cited=manifest.success?manifest.data.filter(f=>citations.some(c=>c.evidenceId===f.id)):[];
 const candidates=await tx.evidence.findMany({where:{organizationId,scanStatus:'CLEAN',reviewStatus:'APPROVED',reviewedAt:{not:null},
  OR:[{obligationId:{in:taskIds}},{id:{in:cited.map(f=>f.id)}}]},orderBy:[{reviewedAt:'desc'},{id:'asc'}],take:31,
  select:{id:true,sha256:true,reviewVersion:true,reviewerId:true,uploadedById:true,obligationId:true}});
 const rows=candidates.slice(0,30).filter(r=>r.reviewerId&&r.uploadedById&&r.reviewerId!==r.uploadedById);
 const originals=rows.filter(r=>cited.some(f=>f.id===r.id&&f.sha256===r.sha256&&f.reviewVersion===r.reviewVersion));
 const chosen=[...originals,...rows.filter(r=>!originals.includes(r)&&taskIds.includes(r.obligationId))].slice(0,8);
 const files=await reviewedFiles(tx,organizationId,chosen.map(f=>f.id));
 const revisions=files.length?await tx.policyRevision.findMany({where:{organizationId,status:'PUBLISHED',publishedAt:{not:null},
  policy:{active:true},OR:files.map(f=>({file:{path:['id'],equals:f.id}}))},take:21,orderBy:[{publishedAt:'desc'},{id:'asc'}],
  select:{id:true,file:true,fileHash:true,number:true,policy:{select:{id:true,currentRevision:true,title:true,controlledEffectivity:true}}}}):[];
 const records=files.map(file=>({
  ...file,taskId:chosen.find(r=>r.id===file.id)!.obligationId,
  citations:originals.some(r=>r.id===file.id)?citations.filter(c=>c.evidenceId===file.id).map(c=>({
   location:c.label||(c.unitKind==='block'?'Section ':'Page ')+c.page,quote:c.quote
  })):[],
  policies:revisions.slice(0,20).filter(r=>r.number===r.policy.currentRevision&&hashValue(r.file)===r.fileHash&&r.fileHash===hashValue(file))
   .map(r=>({id:r.policy.id,revisionId:r.id,title:r.policy.title,number:r.number,controlled:r.policy.controlledEffectivity}))
 }));
 return {files:records,limited:candidates.length>30||rows.length>8||revisions.length>20,
  unverified:citations.some(c=>!originals.some(r=>r.id===c.evidenceId)),importHash:imp.resultHash};
}

async function build(tx:Tx,ctx:AuthorizedContext,ref:z.infer<typeof reference>,memberCheck:typeof requireMember=requireMember){
 await memberCheck(tx,ctx,ADMIN);
 const {organizationId}=ctx;
 const {impact,run,candidate:c}=await impactInTransaction(tx,ctx,ref.runId,ref.key);
 if(run.createdById===ctx.userId)throw new IntelligenceError('Another administrator must review your analysis.',403);
 if(impact.stale||impact.existing||!fresh(run.snapshot)||!engines.includes(run.engineVersion)||
    (run.result as unknown as Analysis).engineVersion!==run.engineVersion||!grounded(c,run.snapshot,run.engineVersion))
   conflict('Source, analysis or profile is no longer eligible. Refresh the review.');
 const prior=await tx.intelligenceDecision.findFirst({where:{organizationId,candidateKey:ref.key,
   run:{snapshotId:run.snapshotId,profileVersion:run.profileVersion}},select:{id:true}});
 if(prior)conflict('A decision already exists for this passage. Refresh My day.');
 const control=ref.controlId?impact.matches.find(m=>m.id===ref.controlId):impact.matches[0];
 if(!control)conflict('No matching active control. Review the analysis in Intelligence.');
 const evidence=await support(tx,organizationId,control.id,control.tasks.map(t=>t.id));
 const mapping=c.mappings.find(m=>m.id===control.theme)!;
 let owner:{id:string;email:string}|null=null;
 try{const member=await memberCheck(tx,{...ctx,userId:control.ownerId},WRITER);owner={id:control.ownerId,email:member.email};}
 catch(e){if(!(e instanceof IntelligenceError&&e.status===403))throw e;}
 const focus=c.interpretation?.action||c.quote;
 const draft={
  title:('Review '+control.title).slice(0,160),
  action:'Compare the procedure with '+(c.interpretation?'the proposed interpretation':'the passage')+' “'+focus.slice(0,135)+(focus.length>135?'…':'')+'”. Check scope and exceptions. '+
   'Test '+control.title.slice(0,80)+'. Collect '+mapping.evidenceNeeded.join(' and ')+'. Record any gap, corrective change and retest result.'
 };
 const plan={organizationId,impact,owner,controlId:control.id,theme:mapping.title,needed:mapping.evidenceNeeded,
  reasons:c.reasons,questions:c.questions,interpretation:c.interpretation??null,change:c.change,
  checkedAt:run.snapshot.lastCheckedAt.toISOString(),snapshotVersion:run.snapshot.version,profileVersion:run.profileVersion,
  resultHash:run.resultHash,evidence,draft};
 return {...plan,planHash:hashValue(plan)};
}
export async function previewAction(ctx:AuthorizedContext,input:unknown){
 const ref=reference.parse(input);
 return workspaceSnapshot(ctx,tx=>build(tx,ctx,ref,readMember),ADMIN);
}
export async function approveAction(ctx:AuthorizedContext,input:unknown,store?:EvidenceObjectStore){
 const d=approval.parse(input);
 const ref={runId:d.runId,key:d.key,controlId:d.controlId};
 futureDate(d.dueDate);
 const before=await previewAction(ctx,ref);
 if(before.planHash!==d.planHash)conflict('Review details changed. Reopen the proposal before approving.');
 const selected=before.evidence.files.filter(f=>d.evidenceIds.includes(f.id));
 if(selected.length!==d.evidenceIds.length)conflict('Select only evidence from the current proposal.');
 // Object storage is outside the DB lock. Bind the byte check to immutable hashes,
 // then recompute the complete proposal in the same transaction that creates the task.
 await verifyReviewedBytes(ctx,selected,store);
 const control=before.impact.matches.find(c=>c.id===d.controlId)!;
 const decision=await decideCandidate(ctx,d.runId,{candidateKey:d.key,decision:'ACCEPTED',
  title:d.title,rationale:d.rationale,assigneeId:d.assigneeId,dueDate:d.dueDate,
  mapping:{controlId:d.controlId,version:control.version,rationale:d.rationale}
 },async tx=>{
  futureDate(d.dueDate);
  const current=await build(tx,ctx,ref);
  if(current.planHash!==d.planHash)conflict('Proposal changed during verification. Review it again.');
  return {notes:d.action,record:{planHash:d.planHash,action:d.action,title:d.title,dueDate:d.dueDate,
   sourceCheckedAt:current.checkedAt,importHash:current.evidence.importHash,
   evidence:selected.map(f=>({id:f.id,sha256:f.sha256,reviewVersion:f.reviewVersion,taskId:f.taskId,
    revisionIds:f.policies.map(p=>p.revisionId)})),comparisonHashes:current.impact.cross.matches.map(m=>m.hash)}};
 });
 return {organizationId:ctx.organizationId,taskId:decision.obligationId!,title:d.title,references:selected.length};
}
export type ActionQueue=Awaited<ReturnType<typeof pendingActions>>;
export type ActionPreview=Awaited<ReturnType<typeof previewAction>>;

const dismissal=reference.extend({controlId:z.uuid(),dismiss:z.literal(true),confirmed:z.literal(true),
 planHash:digest,rationale:z.string().trim().min(40).max(800)});
export async function dismissAction(ctx:AuthorizedContext,input:unknown){
 const d=dismissal.parse(input);
 await decideCandidate(ctx,d.runId,{candidateKey:d.key,decision:'DISMISSED',rationale:d.rationale},async tx=>{
  const current=await build(tx,ctx,d);
  if(current.planHash!==d.planHash)conflict('Proposal changed. Review it again before dismissal.');
  return {notes:'',record:{planHash:d.planHash,controlId:d.controlId,sourceCheckedAt:current.checkedAt}};
 });
 return {organizationId:ctx.organizationId,dismissed:true};
}

const savedReview=z.object({
 planHash:digest,sourceCheckedAt:z.string(),title:z.string(),action:z.string(),dueDate:z.string(),
 evidence:z.array(z.object({id:z.uuid(),sha256:digest,reviewVersion:z.number().int(),taskId:z.uuid()})).max(8)
});
export async function actionReceipt(ctx:AuthorizedContext,id:unknown){
 const taskId=z.uuid().parse(id);
 return workspaceSnapshot(ctx,async tx=>{
  const {organizationId}=ctx;
  const decision=await tx.intelligenceDecision.findFirst({where:{organizationId,obligationId:taskId,decision:'ACCEPTED'},
   select:{id:true,rationale:true,createdAt:true,runId:true,candidateKey:true}});
  if(!decision)throw new IntelligenceError('No accepted decision for this task.',404);
  const event=await tx.auditEvent.findFirst({where:{organizationId,entityId:decision.id,entityType:'IntelligenceDecision',
   action:'intelligence.candidate_accepted'},select:{details:true}});
  const audit=z.object({obligationId:z.literal(taskId),runId:z.literal(decision.runId),candidateKey:z.literal(decision.candidateKey),
   controlId:z.uuid(),controlVersion:z.number(),sourceHash:digest,actionReview:savedReview}).safeParse(event?.details);
  if(!audit.success)return {organizationId,taskId,record:null,rationale:decision.rationale};
  const {actionReview:a,controlId,controlVersion,sourceHash}=audit.data;
  const current=await tx.evidence.findMany({where:{organizationId,id:{in:a.evidence.map(f=>f.id)}},
   select:{id:true,filename:true,sha256:true,reviewVersion:true,obligationId:true,reviewerId:true,uploadedById:true,
    reviewedAt:true,reviewStatus:true,scanStatus:true}});
  const control=await tx.managedControl.findFirst({where:{organizationId,id:controlId},select:{title:true,version:true,enabled:true}});
  const files=a.evidence.map(f=>{
   const row=current.find(r=>r.id===f.id&&r.obligationId===f.taskId);
   const available=!!row&&row.sha256===f.sha256&&row.reviewVersion===f.reviewVersion&&row.scanStatus==='CLEAN'&&
    row.reviewStatus==='APPROVED'&&!!row.reviewedAt&&!!row.reviewerId&&!!row.uploadedById&&row.reviewerId!==row.uploadedById;
   return {...f,filename:available?row.filename:null};
  });
  return {organizationId,taskId,rationale:decision.rationale,record:{planHash:a.planHash,action:a.action,dueDate:a.dueDate,
   approvedAt:decision.createdAt.toISOString(),sourceHash,controlVersion,controlTitle:control?.title,
   changed:!control?.enabled||control?.version!==controlVersion,files}};
 },ADMIN);
}
export type Receipt=Awaited<ReturnType<typeof actionReceipt>>;
