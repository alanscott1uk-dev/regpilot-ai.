import {assertRetryable} from './automation-recovery';
import {queueQuery,queueTimings} from './queue-budget';
import {PROVIDERS} from "../connectors/capacity";
import {Prisma,type AutomationEvent,type EvidenceConnector} from '@prisma/client';
import {z} from 'zod';
import {workspaceSnapshot} from './workspace-snapshot';
import {db} from './db';
import {hashValue} from '../regulatory/intelligence';
import {transaction,DatabaseContention,IntelligenceError} from './intelligence-service';
import {applyConnectorReaction,ReactionInvalid,ReactionPaused} from './connector-reactions';
import {connectorsEnabled,connectorProviderEnabled} from './connector-flags';
import {requireMember,ADMIN} from './workspace-member';
import type {AuthorizedContext} from './authorization';
import type {executeScheduledTick} from '../cron-tick.mjs';
const MAX_ATTEMPTS=5;
export const connectorEventKey=(job:Pick<EvidenceConnector,'organizationId'|'id'|'leaseToken'>)=>hashValue({kind:'connector-reaction:v1',organizationId:job.organizationId,connectorId:job.id,leaseToken:job.leaseToken});
export async function enqueueConnectorEvent(tx:Prisma.TransactionClient,job:EvidenceConnector,input:{kind:'CONNECTOR_OBSERVED'|'CONNECTOR_FAILED';runId?:string;fingerprint:string;changed?:boolean;reasonCode?:string}){
 if(!job.leaseToken)throw Error('Collection lease required');
 return tx.automationEvent.upsert({where:{eventKey:connectorEventKey(job)},update:{},create:{organizationId:job.organizationId,connectorId:job.id,eventKey:connectorEventKey(job),configVersion:job.version,...input}});
}
/** Claim one event per workspace, fairly across workspaces, with database fencing.
 * An optional exact event selector is used by the originating collection only. */
async function claimReady(width:number,exact?:{id:string;organizationId:string},deadline?:number,timing=queueTimings()){
 if(!connectorsEnabled())return [];
 const providers=PROVIDERS.filter(connectorProviderEnabled);
 if(!providers.length)return [];
 const providerFilter=Prisma.sql`AND EXISTS (SELECT 1 FROM "EvidenceConnector" c WHERE c.id=j."connectorId" AND c."organizationId"=j."organizationId" AND c.provider IN (${Prisma.join(providers)}))`;
 const filter=exact?Prisma.sql`AND j.id=${exact.id}::uuid AND j."organizationId"=${exact.organizationId}::uuid`:Prisma.empty;
 // Sort narrow lane records first. A lateral probe can stop after the
 // requested number of eligible workspaces, skipping locked rows in order.
 return queueQuery(tx=>tx.$queryRaw<(AutomationEvent&{reclaimed:boolean;lagMs:number})[]>(Prisma.sql`
 WITH lane AS MATERIALIZED (
  SELECT selected."organizationId"
  FROM (
   SELECT q."organizationId",q."lastDispatchedAt" FROM "DispatchLane" q
   WHERE q.kind='AUTOMATION' AND (q."leaseUntil" IS NULL OR q."leaseUntil"<=NOW())
    ${exact?Prisma.sql`AND q."organizationId"=${exact.organizationId}::uuid`:Prisma.empty}
   ORDER BY q."lastDispatchedAt" ASC NULLS FIRST,q."organizationId" OFFSET 0
  ) queue
  CROSS JOIN LATERAL (
   SELECT l."organizationId" FROM "DispatchLane" l
   WHERE l.kind='AUTOMATION' AND l."organizationId"=queue."organizationId"
    AND (l."leaseUntil" IS NULL OR l."leaseUntil"<=NOW())
    AND NOT EXISTS (SELECT 1 FROM "AutomationEvent" active WHERE active."organizationId"=l."organizationId" AND active.state='PROCESSING' AND active."leaseUntil">NOW())
    AND EXISTS (SELECT 1 FROM "AutomationEvent" j WHERE j."organizationId"=l."organizationId" AND j.state IN ('PENDING','PROCESSING') AND j."availableAt"<=NOW() AND (j."leaseUntil" IS NULL OR j."leaseUntil"<=NOW()) ${filter} ${providerFilter})
   FOR UPDATE OF l SKIP LOCKED LIMIT 1
  ) selected
  ORDER BY queue."lastDispatchedAt" ASC NULLS FIRST,queue."organizationId" LIMIT ${width}
 ), due AS MATERIALIZED (
  SELECT pick.id,pick.reclaimed,gen_random_uuid() AS token FROM lane l CROSS JOIN LATERAL (
   SELECT j.id,(j.state='PROCESSING') AS reclaimed FROM "AutomationEvent" j
   WHERE j."organizationId"=l."organizationId" AND j.state IN ('PENDING','PROCESSING') AND j."availableAt"<=NOW()
    AND (j."leaseUntil" IS NULL OR j."leaseUntil"<=NOW()) ${filter} ${providerFilter}
   ORDER BY j."createdAt",j.id FOR UPDATE OF j SKIP LOCKED LIMIT 1
  ) pick
 ), claimed AS (
  UPDATE "AutomationEvent" j SET state='PROCESSING',"leaseToken"=due.token,"leaseUntil"=clock_timestamp()+interval '60 seconds',attempts=j.attempts+1,version=j.version+1,"updatedAt"=NOW()
  FROM due WHERE j.id=due.id RETURNING j.*,due.reclaimed,
   GREATEST(0,TRUNC(EXTRACT(epoch FROM (NOW()-j."availableAt"))*1000))::float8 AS "lagMs"
 ), advanced AS (
  UPDATE "DispatchLane" l SET "lastDispatchedAt"=clock_timestamp(),"leaseToken"=j."leaseToken","leaseUntil"=j."leaseUntil","dispatchCount"=l."dispatchCount"+1
  FROM claimed j WHERE l."organizationId"=j."organizationId" AND l.kind='AUTOMATION' RETURNING l."organizationId"
 ) SELECT j.* FROM claimed j JOIN advanced a ON a."organizationId"=j."organizationId"`),deadline,timing);
}
export async function claimAutomationEvent(exact?:{id:string;organizationId:string}):Promise<AutomationEvent|null>{
 return (await claimReady(1,exact))?.[0]??null;
}

class AutomationSuperseded extends Error{}
type Handler=(tx:Prisma.TransactionClient,event:AutomationEvent)=>Promise<'DONE'|'CANCELLED'>;
type Tx=Prisma.TransactionClient;
type Owned=AutomationEvent&{configuredById:string;provider:string};

// Take both locks in dispatch order. Read the attempt count and actor from the database.
async function lockClaim(tx:Tx,event:AutomationEvent){
 if(!event.leaseToken)throw new AutomationSuperseded();
 const [current]=await tx.$queryRaw<Owned[]>`
  WITH lane AS MATERIALIZED (
   SELECT "organizationId","leaseToken" FROM "DispatchLane" WHERE kind='AUTOMATION'
    AND "organizationId"=${event.organizationId}::uuid AND "leaseToken"=${event.leaseToken}::uuid
    AND "leaseUntil">clock_timestamp() FOR UPDATE
  ) SELECT j.*,c."configuredById",c.provider FROM lane l
  JOIN "AutomationEvent" j USING ("organizationId","leaseToken")
  JOIN "EvidenceConnector" c ON c.id=j."connectorId" AND c."organizationId"=j."organizationId"
  WHERE j.id=${event.id}::uuid AND j.state='PROCESSING' AND j."leaseUntil">clock_timestamp() FOR UPDATE OF j`;
 if(!current)throw new AutomationSuperseded();
 return current;
}

type Settlement={state:'DONE'|'CANCELLED'|'DEAD'|'PENDING';code:string|null;delayMs?:number;refund?:boolean};
// Last operation in both transactions. Use actual database time after the reaction
// and audit. A missing release rolls back the entire transaction.
async function settle(tx:Tx,current:Owned,result:Settlement){
 const {state,code,delayMs=0,refund=false}=result;
 const released=await tx.$executeRaw`
  WITH settled AS (
   UPDATE "AutomationEvent" SET state=${state},"leaseToken"=NULL,"leaseUntil"=NULL,"lastErrorCode"=${code},
    "availableAt"=CASE WHEN ${state}='PENDING' THEN clock_timestamp()+${delayMs}::int*interval '1 millisecond' ELSE "availableAt" END,
    "finishedAt"=CASE WHEN ${state}='PENDING' THEN NULL ELSE clock_timestamp() END,
    attempts=GREATEST(0,attempts-${refund?1:0}::int),version=version+1,"updatedAt"=clock_timestamp()
   WHERE id=${current.id}::uuid AND "organizationId"=${current.organizationId}::uuid AND state='PROCESSING'
    AND "leaseToken"=${current.leaseToken}::uuid AND "leaseUntil">clock_timestamp() RETURNING "organizationId"
  ) UPDATE "DispatchLane" l SET "leaseToken"=NULL,"leaseUntil"=NULL FROM settled s
   WHERE l.kind='AUTOMATION' AND l."organizationId"=s."organizationId"
    AND l."leaseToken"=${current.leaseToken}::uuid AND l."leaseUntil">clock_timestamp()`;
 if(released!==1)throw new AutomationSuperseded();
}
async function recordFailure(event:AutomationEvent,error:unknown){
 return db.$transaction(async tx=>{
  const current=await lockClaim(tx,event);
  if(error instanceof ReactionPaused||error instanceof DatabaseContention){
   const busy=error instanceof DatabaseContention;
   await settle(tx,current,{state:'PENDING',refund:true,delayMs:busy?15000:60000,code:busy?'DATABASE_BUSY':'PROVIDER_PAUSED'});
   return busy?'DATABASE_BUSY':'RETRY_SCHEDULED';
  }
  const permanent=error instanceof ReactionInvalid,dead=permanent||current.attempts>=MAX_ATTEMPTS;
  const delayMs=Math.min(900000,30000*2**Math.min(5,current.attempts-1))+Math.floor(Math.random()*10000);
  await settle(tx,current,{state:dead?'DEAD':'PENDING',code:permanent?error.code:'AUTOMATION_FAILED',delayMs});
  return dead?'DEAD':'RETRY_SCHEDULED';
 });
}
export async function executeAutomationEvent(event:AutomationEvent,handler:Handler=applyConnectorReaction){
 try{
  return await transaction({organizationId:event.organizationId},async tx=>{
   const current=await lockClaim(tx,event);
   if(!connectorsEnabled()||!connectorProviderEnabled(current.provider))throw new ReactionPaused();
   const state=current.attempts>MAX_ATTEMPTS?'DEAD':await handler(tx,current);
   if(!connectorsEnabled()||!connectorProviderEnabled(current.provider))throw new ReactionPaused();
   await tx.auditEvent.create({data:{organizationId:current.organizationId,actorId:current.configuredById,entityType:'AutomationEvent',entityId:current.id,action:'automation.'+state.toLowerCase(),details:{kind:current.kind,attempt:current.attempts,connectorId:current.connectorId}}});
   await settle(tx,current,{state,code:state==='DEAD'?'WORKER_INTERRUPTED':null});
   return state;
  },8,'leased-connector');
 }catch(error){
  if(error instanceof AutomationSuperseded)return 'SUPERSEDED';
  try{return await recordFailure(event,error);}
  catch(retryError){if(retryError instanceof AutomationSuperseded)return 'SUPERSEDED';throw retryError;}
 }
}
export async function processConnectorEvent(job:EvidenceConnector){
 const row=await db.automationEvent.findUnique({where:{eventKey:connectorEventKey(job)},select:{id:true,organizationId:true}});
 if(!row||row.organizationId!==job.organizationId)return 'ABSENT';
 const claimed=await claimAutomationEvent(row);return claimed?executeAutomationEvent(claimed):'QUEUED';
}
export const maxConnectorEventsPerTick=512;
export async function runAutomationBatch(limit=maxConnectorEventsPerTick,parallelism=2,deadline=Date.now()+20000){
 if(!connectorsEnabled())return {processed:0,outcomes:[],disabled:true};
 if(!Number.isInteger(limit)||limit<1||limit>maxConnectorEventsPerTick||!Number.isInteger(parallelism)||parallelism<1||parallelism>4||!Number.isFinite(deadline))throw Error('Invalid automation worker bounds');
 const started=performance.now(),outcomes:string[]=[],active=new Set<Promise<void>>();
 let admitted=0,dispatches=0,peakInFlight=0,maxQueueLagMs=0,reclaimed=0;
 const failures:unknown[]=[],timing=queueTimings();
 let deferred=false;
 // Refill free slots only. Drain admitted reactions even if one claim fails.
 try{
  while(!failures.length&&admitted<limit&&connectorsEnabled()&&Date.now()<deadline){
   if(active.size===parallelism){await Promise.race(active);continue;}
   const inFlight=active.size;
   const events=await claimReady(Math.min(parallelism-inFlight,limit-admitted),undefined,deadline,timing);
   dispatches++;
   if(events===null){deferred=true;break;}
   if(!events.length){
    if(!inFlight)break;
    // A completion during the query may have freed the only busy workspace.
    if(active.size===inFlight)await Promise.race(active);
    continue;
   }
   for(const event of events){
    admitted++;
    if(event.reclaimed)reclaimed++;
    maxQueueLagMs=Math.max(maxQueueLagMs,event.lagMs);
    const task:Promise<void>=executeAutomationEvent(event)
     .then(outcome=>{outcomes.push(outcome);},error=>{failures.push(error);})
     .finally(()=>{active.delete(task);});
    active.add(task);
    peakInFlight=Math.max(peakInFlight,active.size);
   }
  }
 }finally{await Promise.all(active);}
 if(failures.length)throw failures[0];
 const counts=deferred?null:await queueCounts();
 return {processed:outcomes.length,outcomes,elapsedMs:Math.round(performance.now()-started),dispatches,peakInFlight,maxQueueLagMs,reclaimed,
  ...timing,attention:counts?.dead??0,limitReached:!counts||counts.pending>0,budgetExhausted:Date.now()>=deadline};
}
async function queueCounts(){
 return queueQuery(async tx=>{
  const [row]=await tx.$queryRaw<{pending:boolean;dead:number}[]>`
    SELECT EXISTS(SELECT 1 FROM "AutomationEvent" WHERE state IN ('PENDING','PROCESSING')) AS pending,
     (SELECT count(*)::int FROM "AutomationEvent" WHERE state='DEAD') AS dead`;
  return {pending:Number(row.pending),dead:row.dead};
 });
}
type Tick=Awaited<ReturnType<typeof executeScheduledTick>>;
/** Other workers may enqueue while this tick finishes. Include their pending or dead events in health. */
export async function finalizeAutomationTick<T extends Tick>(result:T,read=async()=>{
 const counts=await queueCounts();
 if(!counts)throw Error('Automation queue health unavailable');
 return counts;
}):Promise<T>{
 const part=result.modules.automations;if(!part)return result;
 try{
  const {pending,dead}=await read();
  const state=part.state==='failed'?'failed':part.attention||dead?'attention':pending?'backlog':part.state;
  return {...result,ok:result.ok&&dead===0,modules:{...result.modules,automations:{...part,state,attention:Math.max(part.attention,dead)}}};
 }catch{return {...result,ok:false,modules:{...result.modules,automations:{...part,state:'failed',attention:Math.max(part.attention,1)}}};}
}
export async function automationHealth(ctx:AuthorizedContext){
 return workspaceSnapshot(ctx,async tx=>{
  const groups=await tx.automationEvent.groupBy({by:['state'],where:{organizationId:ctx.organizationId},_count:{_all:true},_min:{createdAt:true}});
  const dead=await tx.automationEvent.findMany({where:{organizationId:ctx.organizationId,state:'DEAD'},orderBy:{createdAt:'asc'},take:20,select:{id:true,kind:true,connectorId:true,version:true,attempts:true,replayCount:true,lastErrorCode:true,createdAt:true}});
  const pending=groups.filter(g=>['PENDING','PROCESSING'].includes(g.state));
  const oldest=pending.flatMap(g=>g._min.createdAt?[g._min.createdAt.getTime()]:[]);
  return {counts:Object.fromEntries(groups.map(g=>[g.state,g._count._all])),oldestPendingAgeSeconds:oldest.length?Math.max(0,Math.floor((Date.now()-Math.min(...oldest))/1000)):0,deadLetters:dead,deadLetterLimitReached:(groups.find(g=>g.state==='DEAD')?._count._all||0)>20};
 });
}
export async function replayAutomationEvent(ctx:AuthorizedContext,id:string,version:number){
 if(!connectorsEnabled())throw new IntelligenceError('Automation awaits activation',503);
 if(!z.uuid().safeParse(id).success||!Number.isSafeInteger(version)||version<1)throw new IntelligenceError('Invalid automation selection');
 return transaction(ctx,async tx=>{
  await requireMember(tx,ctx,ADMIN);
  await assertRetryable(tx,ctx.organizationId,id,version);
  const changed=await tx.automationEvent.updateMany({where:{id,organizationId:ctx.organizationId,version,state:'DEAD',replayCount:{lt:5}},data:{state:'PENDING',attempts:0,replayCount:{increment:1},version:{increment:1},availableAt:new Date(),finishedAt:null,lastErrorCode:null,leaseToken:null,leaseUntil:null}});
  if(!changed.count)throw new IntelligenceError('Failed automation changed, is unavailable, or reached its replay limit',409);
  await tx.auditEvent.create({data:{organizationId:ctx.organizationId,actorId:ctx.userId,entityType:'AutomationEvent',entityId:id,action:'automation.replay_requested',details:{version}}});
  return {id,state:'PENDING',version:version+1};
 });
}
export async function pruneAutomationEvents(){
 return db.$executeRaw`WITH old AS (SELECT id FROM "AutomationEvent" WHERE state IN ('DONE','CANCELLED') AND "finishedAt"<NOW()-interval '30 days' ORDER BY "finishedAt" LIMIT 500 FOR UPDATE SKIP LOCKED) DELETE FROM "AutomationEvent" e USING old WHERE e.id=old.id`;
}
