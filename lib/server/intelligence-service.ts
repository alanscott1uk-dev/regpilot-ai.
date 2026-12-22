import {writeControlLink} from "./control-link";
import {Prisma} from "@prisma/client";
import {db} from "./db";
import type {AuthorizedContext} from "./authorization";
import {analysePublication,ENGINE_VERSION,evidenceReadiness,hashValue,parseProfile,type Analysis} from "../regulatory/intelligence";
import {sourceTextHash} from "../regulatory/source-fingerprint.mjs";
import {allowedEmail} from '../ai/security.mjs';
import {requireMember,ADMIN,WRITER} from './workspace-member';

export class IntelligenceError extends Error {
  constructor(message:string,public status=400){super(message);this.name="IntelligenceError";}
}
const json = (value:unknown) => value as Prisma.InputJsonValue;
function requireRole(ctx:AuthorizedContext,review=false) {
  if (!(review ? ["OWNER","ADMIN"] : ["OWNER","ADMIN","EDITOR"]).includes(ctx.role)) throw new IntelligenceError("Your role cannot perform this action",403);
}
function uuid(value:string) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) throw new IntelligenceError("Invalid record identifier");
}
export class DatabaseContention extends IntelligenceError {
 constructor(){super("Another transaction changed these records. Try again.",409);}
}
class WorkspaceLockBusy extends Error{}
type IsolationMode='workspace'|'leased-connector';
// The connector row and its owner/control are locked explicitly. Each connector transaction
// reads one consistent tenant snapshot without serializable predicate conflicts on other tenants' inserts.
// Never take its snapshot while waiting on a previous writer for the same organisation.
export async function transaction<T>(ctx:AuthorizedContext,fn:(tx:Prisma.TransactionClient)=>Promise<T>,serializationAttempts=3,mode:IsolationMode='workspace'):Promise<T> {
  const lockDeadline=Date.now()+12000;
  for(let attempt=0;attempt<serializationAttempts;attempt++) {
    try {return await db.$transaction(async tx => {
      if(mode==='leased-connector'){
        const [slot]=await tx.$queryRaw<{locked:boolean}[]>`SELECT pg_try_advisory_xact_lock(hashtextextended(${ctx.organizationId}, 0)) AS locked`;
        if(!slot?.locked)throw new WorkspaceLockBusy();
      }else{
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${ctx.organizationId}, 0))`;
      }
      return fn(tx);
    },{isolationLevel:mode==='leased-connector'?"RepeatableRead":"Serializable",maxWait:5000,timeout:12000});}
    catch(e) {
      if(e instanceof WorkspaceLockBusy){
        if(Date.now()>=lockDeadline)throw new DatabaseContention();
        await new Promise(resolve=>setTimeout(resolve,12+Math.random()*24));
        attempt--; // No callback ran. Retry admission with a new snapshot.
        continue;
      }
      if(!(e instanceof Prisma.PrismaClientKnownRequestError))throw e;
      if(e.code==='P2002'){
        if(attempt<2)continue;
        throw new IntelligenceError("Another change was saved at the same time. Refresh and retry.",409);
      }
      const sqlState=String(e.meta?.code??'');
      if(e.code==='P2034'||(e.code==='P2010'&&['40001','40P01'].includes(sqlState))){
        if(attempt+1>=serializationAttempts)throw new DatabaseContention();
        const delay=Math.min(250,8*2**attempt);
        await new Promise(resolve=>setTimeout(resolve,delay/2+Math.random()*delay));
        continue;
      }
      throw e;
    }
  }
  throw new IntelligenceError("Unable to save this change",409);
}
export async function saveBusinessProfile(ctx:AuthorizedContext,input:unknown,version:number) {
  requireRole(ctx,true);
  let profile;try {profile=parseProfile(input);} catch {throw new IntelligenceError("Choose recognised activities and UK nations");}
  if(!Number.isInteger(version)||version<0)throw new IntelligenceError("Invalid profile version");
  return transaction(ctx,async tx=>{
    const current=await tx.businessProfile.findUnique({where:{organizationId:ctx.organizationId}});
    if((current?.version||0)!==version)throw new IntelligenceError("Your business profile changed. Refresh before saving.",409);
    const saved=await tx.businessProfile.upsert({where:{organizationId:ctx.organizationId},
      create:{organizationId:ctx.organizationId,activities:profile.activities,jurisdictions:profile.jurisdictions,updatedById:ctx.userId},
      update:{activities:profile.activities,jurisdictions:profile.jurisdictions,updatedById:ctx.userId,version:{increment:1}}});
    await tx.auditEvent.create({data:{organizationId:ctx.organizationId,actorId:ctx.userId,action:"intelligence.profile_updated",entityType:"BusinessProfile",entityId:ctx.organizationId,details:{version:saved.version}}});
    return saved;
  });
}
export async function createIntelligenceRun(ctx:AuthorizedContext,snapshotId:string,guard?:(tx:Prisma.TransactionClient)=>Promise<void>) {
  requireRole(ctx);uuid(snapshotId);
  return transaction(ctx,async tx=>{
    if(guard)await guard(tx);
    const snapshot=await tx.regulatorySnapshot.findFirst({where:{id:snapshotId,organizationId:ctx.organizationId}});
    if(!snapshot)throw new IntelligenceError("Source snapshot not found",404);
    if(sourceTextHash(snapshot.bodyText)!==snapshot.contentHash)throw new IntelligenceError("Source integrity check failed",409);
    const profile=await tx.businessProfile.findUnique({where:{organizationId:ctx.organizationId}});
    if(!profile)throw new IntelligenceError("Save your business profile first",409);
    const existing=await tx.intelligenceRun.findUnique({where:{organizationId_snapshotId_profileVersion_engineVersion:{organizationId:ctx.organizationId,snapshotId,profileVersion:profile.version,engineVersion:ENGINE_VERSION}}});
    if(existing)return {id:existing.id,reused:true};
    const count=await tx.intelligenceRun.count({where:{organizationId:ctx.organizationId,createdAt:{gte:new Date(Date.now()-86400000)}}});
    if(count>=30)throw new IntelligenceError("The daily limit of 30 analyses per organisation has been reached",429);
    const previous=await tx.regulatorySnapshot.findFirst({where:{organizationId:ctx.organizationId,sourceId:snapshot.sourceId,firstCapturedAt:{lt:snapshot.firstCapturedAt}},orderBy:{firstCapturedAt:"desc"}});
    const business=parseProfile(profile);
    const result=analysePublication({sourceId:snapshot.sourceId,text:snapshot.bodyText,previousText:previous?.bodyText,profile:business});
    const run=await tx.intelligenceRun.create({data:{organizationId:ctx.organizationId,snapshotId,profileVersion:profile.version,profile:json(business),engineVersion:ENGINE_VERSION,result:json(result),resultHash:hashValue(result),createdById:ctx.userId}});
    await tx.auditEvent.create({data:{organizationId:ctx.organizationId,actorId:ctx.userId,action:"intelligence.analysis_created",entityType:"IntelligenceRun",entityId:run.id,details:{snapshotId,contentHash:snapshot.contentHash,engineVersion:ENGINE_VERSION,candidates:result.candidates.length,profileVersion:profile.version}}});
    return {id:run.id,reused:false};
  });
}
export async function getIntelligenceWorkspace(ctx:AuthorizedContext) {
  const [profile,runs,snapshots,members]=await Promise.all([
    db.businessProfile.findUnique({where:{organizationId:ctx.organizationId}}),
    db.intelligenceRun.findMany({where:{organizationId:ctx.organizationId},orderBy:{createdAt:"desc"},take:20,
      include:{snapshot:{select:{id:true,sourceId:true,title:true,url:true,contentHash:true,reviewStatus:true,lastCheckedAt:true,firstCapturedAt:true}},decisions:{include:{obligation:{select:{id:true,title:true,status:true,evidence:{where:{organizationId:ctx.organizationId},select:{scanStatus:true,reviewStatus:true,uploadedById:true,reviewerId:true,reviewedAt:true}}}}}}}}),
    db.regulatorySnapshot.findMany({where:{organizationId:ctx.organizationId},orderBy:{firstCapturedAt:"desc"},distinct:["sourceId"],take:30,select:{id:true,sourceId:true,title:true,lastCheckedAt:true,reviewStatus:true}}),
    db.membership.findMany({where:{organizationId:ctx.organizationId,role:{in:['OWNER','ADMIN','EDITOR']}},orderBy:{userId:'asc'},take:201,select:{role:true,user:{select:{id:true,email:true}}}})
  ]);
  // The same passage can occur in both the semantic and the rules analysis.
  // Retain its actual decision provenance even if the other run fell outside the display window.
  const related=runs.length?await db.intelligenceDecision.findMany({
    where:{organizationId:ctx.organizationId,run:{OR:runs.map(r=>({snapshotId:r.snapshotId,profileVersion:r.profileVersion}))}},
    select:{candidateKey:true,decision:true,rationale:true,obligationId:true,runId:true,
      run:{select:{snapshotId:true,profileVersion:true}}},orderBy:[{createdAt:'desc'},{id:'desc'}]
  }):[];
  return {profile,members:members.slice(0,200).filter(m=>allowedEmail(m.user.email,process.env.REGPILOT_AI_ALLOWED_EMAILS)),membersLimited:members.length>200,sources:snapshots.map(s=>({...s,stale:Date.now()-s.lastCheckedAt.getTime()>7*86400000})),
    runs:runs.map(run=>({
      ...run,result:hashValue(run.result)===run.resultHash ? run.result : null,
      integrityValid:hashValue(run.result)===run.resultHash,
      stale:profile?.version!==run.profileVersion||snapshots.find(s=>s.sourceId===run.snapshot.sourceId)?.id!==run.snapshotId,
      passageDecisions:related.filter(d=>d.runId!==run.id&&d.run.snapshotId===run.snapshotId&&d.run.profileVersion===run.profileVersion)
        .map(({runId,candidateKey,decision,rationale,obligationId})=>({runId,candidateKey,decision,rationale,obligationId})),
      decisions:run.decisions.map(d=>({...d,obligation:d.obligation ? {id:d.obligation.id,title:d.obligation.title,status:d.obligation.status,evidence:evidenceReadiness(d.obligation.evidence)} : null}))
    }))};
}
/** Trace accepted work back to a superseded source; do not silently invalidate approvals. */
export async function getSourceImpact(ctx:AuthorizedContext){
  const latest=await db.regulatorySnapshot.findMany({where:{organizationId:ctx.organizationId},orderBy:{firstCapturedAt:"desc"},distinct:["sourceId"],take:30,select:{id:true,sourceId:true,title:true,contentHash:true,url:true}});
  if(!latest.length)return {tasks:[],limitReached:false};
  const affected=await db.intelligenceDecision.findMany({where:{organizationId:ctx.organizationId,decision:"ACCEPTED",obligationId:{not:null},run:{OR:latest.map(s=>({snapshot:{sourceId:s.sourceId,contentHash:{not:s.contentHash}}}))}},orderBy:{createdAt:"desc"},take:101,
    select:{run:{select:{snapshot:{select:{sourceId:true,contentHash:true}}}},obligation:{select:{id:true,title:true,status:true,_count:{select:{evidence:{where:{organizationId:ctx.organizationId}}}}}}}});
  return {tasks:affected.slice(0,100).flatMap(d=>{
    const current=latest.find(s=>s.sourceId===d.run.snapshot.sourceId);
    if(!d.obligation||!current)return [];
    return [{taskId:d.obligation.id,title:d.obligation.title,status:d.obligation.status,evidenceFiles:d.obligation._count.evidence,sourceTitle:current.title,sourceUrl:current.url,previousHash:d.run.snapshot.contentHash,currentHash:current.contentHash}];
  }),limitReached:affected.length>100};
}
export async function decideCandidate(ctx:AuthorizedContext,runId:string,input:{candidateKey:string;decision:string;rationale:string;ownerName?:string;assigneeId?:string;dueDate?:string;title?:string;mapping?:{controlId:string;version:number;rationale:string}},
  verifyPlan?:(tx:Prisma.TransactionClient)=>Promise<{notes:string;record:Prisma.InputJsonObject}>) {
  requireRole(ctx,true);uuid(runId);
  if(!/^[a-f0-9]{64}$/.test(input.candidateKey)||!["ACCEPTED","DISMISSED"].includes(input.decision))throw new IntelligenceError("Choose a valid recommendation and decision");
  if(typeof input.rationale!=="string"||input.rationale.trim().length<20||input.rationale.length>800)throw new IntelligenceError("Explain your decision in 20 to 800 characters");
  const rationale=input.rationale.trim();
  const mapping=input.mapping;
  if(mapping){
    if(input.decision!=="ACCEPTED"||typeof mapping.rationale!=="string"||mapping.rationale.trim().length<40||
       mapping.rationale.length>1200||!Number.isInteger(mapping.version)||mapping.version<1)
      throw new IntelligenceError("A control link needs an accepted task and an explanation of its scope.");
    uuid(mapping.controlId);
  }
  let dueDate:Date|undefined;
  if(input.decision==="ACCEPTED") {
    if(!input.title?.trim()||input.title.length>160||(!input.assigneeId&&(!input.ownerName?.trim()||input.ownerName.length>80)))throw new IntelligenceError("Enter a task title and choose an owner");
    if(input.assigneeId)uuid(input.assigneeId);
    if(!/^\d{4}-\d{2}-\d{2}$/.test(input.dueDate||""))throw new IntelligenceError("Choose a target date for the task");
    dueDate=new Date(input.dueDate+"T00:00:00.000Z");
    if(Number.isNaN(dueDate.getTime())||dueDate.toISOString().slice(0,10)!==input.dueDate)throw new IntelligenceError("Invalid target date");
  }
  return transaction(ctx,async tx=>{
    await requireMember(tx,ctx,ADMIN);
    const run=await tx.intelligenceRun.findFirst({where:{id:runId,organizationId:ctx.organizationId},include:{snapshot:true}});
    if(!run)throw new IntelligenceError("Analysis not found",404);
    if(run.createdById===ctx.userId)throw new IntelligenceError("A different administrator must review this analysis",403);
    if(hashValue(run.result)!==run.resultHash||sourceTextHash(run.snapshot.bodyText)!==run.snapshot.contentHash)throw new IntelligenceError("Analysis or source integrity check failed",409);
    const result=run.result as unknown as Analysis;
    const candidate=result.candidates.find(c=>c.key===input.candidateKey);
    if(!candidate||run.snapshot.bodyText.slice(candidate.start,candidate.end)!==candidate.quote)throw new IntelligenceError("Candidate is not supported by the saved source",409);
    const recorded=await tx.intelligenceDecision.findFirst({where:{organizationId:ctx.organizationId,candidateKey:input.candidateKey,
      run:{snapshotId:run.snapshotId,profileVersion:run.profileVersion}},select:{id:true}});
    if(recorded)throw new IntelligenceError("This passage already has a decision for this source and business profile. Refresh the inbox.",409);
    const [profile,latest]=await Promise.all([
      tx.businessProfile.findUnique({where:{organizationId:ctx.organizationId}}),
      tx.regulatorySnapshot.findFirst({where:{organizationId:ctx.organizationId,sourceId:run.snapshot.sourceId},orderBy:[{firstCapturedAt:"desc"},{id:"desc"}]})
    ]);
    if(profile?.version!==run.profileVersion||latest?.id!==run.snapshotId)throw new IntelligenceError("Source or business profile changed. Generate a fresh analysis.",409);
    // Desk approvals re-read all referenced records in this transaction before writing.
    const plan=verifyPlan?await verifyPlan(tx):undefined;
    let obligationId:string|null=null;
    if(input.decision==="ACCEPTED") {
      let ownerName=input.ownerName?.trim()||'';
      if(input.assigneeId){
        try{ownerName=(await requireMember(tx,{...ctx,userId:input.assigneeId},WRITER)).email;}
        catch(error){if(error instanceof IntelligenceError)throw new IntelligenceError('Choose a current approved team member as the task owner.',409);throw error;}
      }
      if(run.snapshot.reviewStatus!=="REVIEWED")throw new IntelligenceError("Complete independent source review before creating tasks",409);
      if(Date.now()-run.snapshot.lastCheckedAt.getTime()>7*86400000)throw new IntelligenceError("Recheck this source before creating tasks; its last check is over seven days old",409);
      const duplicate=await tx.obligation.findUnique({where:{organizationId_originKey:{organizationId:ctx.organizationId,originKey:candidate.key}}});
      if(duplicate)throw new IntelligenceError("This source passage already has a task. Review the existing team task instead.",409);
      const task=await tx.obligation.create({data:{organizationId:ctx.organizationId,title:input.title!.trim(),ownerName,assigneeId:input.assigneeId||null,dueDate:dueDate!,category:"Regulatory follow-up",sourceUrl:run.snapshot.url,sourceCheckedAt:run.snapshot.lastCheckedAt,originKey:candidate.key,
        notes:plan?.notes??("Human-reviewed follow-up, not a legal compliance verdict. "+rationale).slice(0,500)}});
      obligationId=task.id;
      if(mapping){
        const control=await tx.managedControl.findFirst({where:{organizationId:ctx.organizationId,id:mapping.controlId,
          enabled:true,version:mapping.version,programmeImport:{status:"ACCEPTED"},theme:{in:candidate.mappings.map(m=>m.id)}},select:{id:true}});
        if(!control)throw new IntelligenceError("Control changed or is outside this recommendation. Refresh and check the mapping.",409);
        await writeControlLink(tx,ctx,control.id,task.id,mapping.rationale.trim());
      }
    }
    const decision=await tx.intelligenceDecision.create({data:{organizationId:ctx.organizationId,runId,candidateKey:input.candidateKey,decision:input.decision,rationale,reviewerId:ctx.userId,obligationId}});
    await tx.auditEvent.create({data:{organizationId:ctx.organizationId,actorId:ctx.userId,action:"intelligence.candidate_"+input.decision.toLowerCase(),entityType:"IntelligenceDecision",entityId:decision.id,details:{runId,candidateKey:candidate.key,resultHash:run.resultHash,snapshotId:run.snapshotId,sourceHash:run.snapshot.contentHash,profileVersion:run.profileVersion,obligationId,...(plan?{actionReview:plan.record}:{}),...(mapping?{controlId:mapping.controlId,controlVersion:mapping.version}:{}),assigneeId:input.decision==='ACCEPTED'?input.assigneeId||null:null}}});
    return decision;
  });
}
