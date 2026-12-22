import {workspaceSnapshot} from './workspace-snapshot';
import {resilientRead} from './horizon-reserve';
import {observationIssue,snapshotOf} from '../horizon/briefing';
import {unstable_cache} from 'next/cache';
import {gzipSync,gunzipSync} from 'node:zlib';
import {viewWatchlist} from './horizon-watchlists';
import {MAX_WATCHLISTS, matchesHorizonView, matchingPhrase} from '../horizon/watchlists';
import {createHash} from 'node:crypto';
import {z} from 'zod';
import {PUBLIC_HORIZON_URL,MAX_REPORT_BYTES,validateReport,reportState,type HorizonReport} from '../horizon/model';
import {boundedJson,collectHorizon} from '../horizon/collector';
import {transaction} from './workspace-transaction';
import {IntelligenceError} from './workspace-error';
import {requireMember,WRITER} from './workspace-member';
import type {AuthorizedContext} from './authorization';
// Keep a candidate's expanded discovery feeds isolated from the shared published snapshot.
const readPreview=unstable_cache(async(commit:string)=>{
 let previous:unknown=null;
 try{previous=await boundedJson(PUBLIC_HORIZON_URL,fetch,MAX_REPORT_BYTES);}catch{/* The collector can establish a fresh baseline. */}
 const report=await collectHorizon(previous,fetch,new Date(),{codeCommit:commit,runId:null});
 report.collectionMode='ON_DEMAND_PREVIEW';
 return gzipSync(JSON.stringify(report)).toString('base64');
},['regpilot-horizon-release-preview-v1'],{revalidate:3600});
export async function readPublicHorizon():Promise<HorizonReport>{
 const commit=process.env.VERCEL_GIT_COMMIT_SHA;
 if(process.env.VERCEL_ENV==='preview'&&commit&&/^[a-f0-9]{40}$/.test(commit)){
  const data=await readPreview(commit);
  return validateReport(JSON.parse(gunzipSync(Buffer.from(data,'base64'),{maxOutputLength:MAX_REPORT_BYTES}).toString('utf8')));
 }
 return resilientRead(readPublishedHorizon);
}
// An independent discovery refresh must not reset the clock on the text probe.
export async function readMonitoredHorizon(){
 if(process.env.VERCEL_ENV==='preview')return {report:await readPublicHorizon(),primary:null};
 let primary:HorizonReport|null=null;
 const report=await resilientRead(async()=>{const snapshot=await readPublishedHorizon();primary=snapshot;return snapshot;});
 return {report,primary:primary as HorizonReport|null};
}
export async function readPublishedHorizon(){
 // The data branch is the durable snapshot. Read it afresh so platform cache
 // revalidation cannot hide a successfully published collection from the UI.
 const raw=await boundedJson(PUBLIC_HORIZON_URL,fetch,MAX_REPORT_BYTES,'no-store');
 return validateReport(raw);
}
const hash=z.string().regex(/^[a-f0-9]{32}$/);
const inputSchema=z.object({itemId:hash,revision:hash,action:z.enum(['queue','dismiss']),notes:z.string().trim().min(20).max(800),ownerId:z.uuid().optional(),dueDate:z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),reviewAcknowledged:z.literal(true),watchlist:z.object({id:z.uuid(),version:z.number().int().positive()}).strict().optional()}).strict();
export async function horizonWorkspace(ctx:AuthorizedContext){return workspaceSnapshot(ctx,async (tx,member)=>{
 const [events,members,profile,watchlists,open]=await Promise.all([
  tx.auditEvent.findMany({where:{organizationId:ctx.organizationId,action:{in:['horizon.review_queued','horizon.dismissed']}},orderBy:[{createdAt:'desc'},{id:'desc'}],take:501,select:{entityId:true,details:true,createdAt:true}}),
  tx.membership.findMany({where:{organizationId:ctx.organizationId,role:{in:['OWNER','ADMIN','EDITOR']}},take:100,select:{user:{select:{id:true,email:true}}}}),
  tx.businessProfile.findUnique({where:{organizationId:ctx.organizationId},select:{activities:true}}),
  tx.horizonWatchlist.findMany({where:{organizationId:ctx.organizationId,archived:false},orderBy:[{name:'asc'},{id:'asc'}],take:MAX_WATCHLISTS}),
  // Retain outstanding work even when the source rolls out of the discovery window.
  tx.obligation.findMany({
    where:{organizationId:ctx.organizationId,automationKey:{startsWith:'horizon:'},status:{in:['OPEN','IN_PROGRESS']}},
    orderBy:[{dueDate:'asc'},{id:'asc'}],take:101,
    select:{id:true,title:true,status:true,ownerName:true,dueDate:true,sourceCheckedAt:true,
      _count:{select:{evidence:{where:{organizationId:ctx.organizationId,scanStatus:'CLEAN',reviewStatus:'APPROVED'}}}}}
  })
 ]);
 const states=new Map<string,unknown>();for(const e of events.slice(0,500))if(!states.has(e.entityId))states.set(e.entityId,{...e.details as object,decidedAt:e.createdAt.toISOString()});
 const openReviews=open.slice(0,100).map(({dueDate,sourceCheckedAt,_count,...task})=>({
   ...task,dueDate:dueDate.toISOString().slice(0,10),sourceChecked:!!sourceCheckedAt,approvedFiles:_count.evidence
 }));
 return {openReviews,moreReviews:open.length>100,watchlists:watchlists.map(viewWatchlist),role:member.role,members:members.map(m=>m.user),activities:profile?.activities||[],decisions:[...states.values()],limited:events.length>500};
});}
export async function triageHorizon(ctx:AuthorizedContext,input:unknown,load:()=>Promise<HorizonReport>=readPublicHorizon){
 const v=inputSchema.parse(input);
 await transaction(ctx,tx=>requireMember(tx,ctx,WRITER));
 const report=validateReport(await load()),item=report.items.find(i=>i.id===v.itemId&&i.revision===v.revision);
 if(!item)throw new IntelligenceError('This publication revision changed. Refresh and inspect the official source.',409);
 const issue=observationIssue(item,report,reportState(report));
 if(issue)throw new IntelligenceError(issue,409);
 const entityId=item.id+':'+item.revision,key='horizon:'+createHash('sha256').update(entityId).digest('hex').slice(0,56);
 return transaction(ctx,async tx=>{
  await requireMember(tx,ctx,WRITER);
  const existing=await tx.obligation.findUnique({where:{organizationId_automationKey:{organizationId:ctx.organizationId,automationKey:key}}});
  if(existing){if(v.action==='dismiss')throw new IntelligenceError('This revision already has review work. Manage that task instead of dismissing it.',409);return {taskId:existing.id,reused:true,state:'queued',itemId:item.id,revision:item.revision};}
  const earlier=await tx.auditEvent.findFirst({where:{organizationId:ctx.organizationId,entityId,action:'horizon.dismissed'},orderBy:{createdAt:'desc'}});
  if(v.action==='dismiss'&&earlier)return {state:'dismissed',taskId:null,reused:true,itemId:item.id,revision:item.revision};
  let watchlist;
  if (v.watchlist) {
    const row=await tx.horizonWatchlist.findUnique({where:{organizationId_id:{organizationId:ctx.organizationId,id:v.watchlist.id}}});
    if (!row || row.archived || row.version!==v.watchlist.version) {
      throw new IntelligenceError('This watchlist changed or is unavailable. Refresh the watchlists before reviewing.',409);
    }
    const {id,name,version,filters}=viewWatchlist(row);
    if (!matchesHorizonView(item,filters,report.generatedAt,Boolean(earlier))) {
      throw new IntelligenceError('This revision no longer matches the saved watchlist. Refresh the feed and watchlist.',409);
    }
    watchlist={id,name,version,filters,matchedPhrase:matchingPhrase(item,filters.phrases)??null};
  }
  let taskId:string|null=null;
  if(v.action==='queue'){
   if(!v.ownerId||!v.dueDate)throw new IntelligenceError('Choose an owner and an operational review date');
   const date=new Date(v.dueDate+'T00:00:00Z'),today=new Date(new Date().toISOString().slice(0,10)+'T00:00:00Z');
   if(!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==v.dueDate||date<today||date.getTime()>today.getTime()+365*86400000)throw new IntelligenceError('Choose a real review date within the next year');
   const owner=await requireMember(tx,{...ctx,userId:v.ownerId},WRITER).catch(error=>{
    if(error instanceof IntelligenceError)throw new IntelligenceError('Choose an active owner in this workspace',409);
    throw error;
   });
   const task=await tx.obligation.create({data:{organizationId:ctx.organizationId,automationKey:key,title:('Assess publication: '+item.title).slice(0,160),category:'Horizon scanning review',ownerName:owner.email,assigneeId:v.ownerId,dueDate:date,sourceUrl:item.url,status:'OPEN',notes:'Discovery metadata, not a verified legal obligation. Read the official publication and attachments, assess jurisdiction, applicability and effective dates, and record the decision. The due date is an internal review target.\n\nReviewer context: '+v.notes+(watchlist?'\n\nShared watchlist: '+watchlist.name+' (version '+watchlist.version+')'+(watchlist.matchedPhrase?' · Matched “'+watchlist.matchedPhrase+'”':''):'')}});taskId=task.id;
  }
  const state=taskId?'queued':'dismissed';
  await tx.auditEvent.create({data:{organizationId:ctx.organizationId,actorId:ctx.userId,action:taskId?'horizon.review_queued':'horizon.dismissed',entityType:'HorizonItem',entityId,details:{itemId:item.id,revision:item.revision,state,taskId,notes:v.notes,snapshot:snapshotOf(item),url:item.url,feedGeneratedAt:report.generatedAt,observedAt:item.observedAt,...(watchlist?{watchlist}:{})}}});
  return {itemId:item.id,revision:item.revision,state,taskId,reused:false,...(watchlist?{watchlist}:{})};
 });
}
