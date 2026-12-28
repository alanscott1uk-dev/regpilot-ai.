import {Prisma} from '@prisma/client';
import {allowedEmail} from '../ai/security.mjs';
import type {AuthorizedContext} from './authorization';
import {connectorProviderEnabled} from './connector-flags';
import {IntelligenceError} from './workspace-error';
import {ADMIN} from './workspace-member';
import {workspaceSnapshot} from './workspace-snapshot';

const select={
 id:true,version:true,kind:true,state:true,lastErrorCode:true,attempts:true,replayCount:true,configVersion:true,createdAt:true,
 connector:{select:{provider:true,version:true,enabled:true,configuredById:true,control:{select:{title:true,enabled:true}}}}
} satisfies Prisma.AutomationEventSelect;
type Row=Prisma.AutomationEventGetPayload<{select:typeof select}>;
const pageSize=8;
const maxReplays=5;
const retryable=new Set(['AUTOMATION_FAILED','WORKER_INTERRUPTED']);

// Only decisions and operator guidance cross the API. Do not send provider
// bodies, raw errors, input fingerprints, actor addresses or worker tokens.
function decision(row:Row,authorised:boolean){
 const stop=(reason:string)=>({canRetry:false,reason});
 if(row.state==='PROCESSING')return stop('The worker stopped before finishing. The next worker can pick this up automatically.');
 if(row.state==='PENDING')return stop('This has been waiting for over an hour. Check that the worker and connection are running.');
 if(row.lastErrorCode==='INPUT_INTEGRITY_FAILED')return stop('The evidence could not be verified. Inspect the original and collect a new reading.');
 if(!retryable.has(row.lastErrorCode??''))return stop('This problem needs investigation before another attempt.');
 if(row.replayCount>=maxReplays)return stop('The retry limit has been reached. Ask the service operator to investigate.');
 if(!authorised)return stop('An administrator needs to take ownership of this connection.');
 if(row.connector.version!==row.configVersion)return stop('The connection has changed. Check its current settings and collect a new reading.');
 if(!row.connector.enabled||!row.connector.control.enabled||!connectorProviderEnabled(row.connector.provider))
  return stop('The connection or control is paused. Check its settings before collecting again.');
 return {canRetry:true,reason:'Automatic attempts stopped. Retry the follow-up using the existing collection record.'};
}
async function authorisedOwners(tx:Prisma.TransactionClient,organizationId:string,rows:Row[]){
 if(!rows.length)return new Set<string>();
 const people=await tx.membership.findMany({where:{organizationId,userId:{in:rows.map(row=>row.connector.configuredById)},role:{in:['OWNER','ADMIN']}},
  select:{userId:true,user:{select:{email:true}}}});
 return new Set(people.filter(p=>allowedEmail(p.user.email,process.env.REGPILOT_AI_ALLOWED_EMAILS)).map(p=>p.userId));
}

export async function assertRetryable(tx:Prisma.TransactionClient,organizationId:string,id:string,version:number){
 const row=await tx.automationEvent.findFirst({where:{id,organizationId,version,state:'DEAD'},select});
 if(!row)throw new IntelligenceError('This follow-up changed or is unavailable. Refresh the list.',409);
 const owners=await authorisedOwners(tx,organizationId,[row]);
 const result=decision(row,owners.has(row.connector.configuredById));
 if(!result.canRetry)throw new IntelligenceError(result.reason,409);
}

export async function automationRecovery(ctx:AuthorizedContext,page=1){
 if(!Number.isSafeInteger(page)||page<1||page>1000000)throw new IntelligenceError('Invalid recovery page',400);
 return workspaceSnapshot(ctx,async tx=>{
  const now=new Date(),{organizationId}=ctx;
  // Count a pending event only after two normal half-hourly worker windows.
  // Future retries and active leases are not failures.
  const where:Prisma.AutomationEventWhereInput={organizationId,OR:[
   {state:'DEAD'},
   {state:'PENDING',availableAt:{lte:new Date(+now-3600000)}},
   {state:'PROCESSING',OR:[{leaseUntil:{lte:now}},{leaseUntil:null}]}
  ]};
  const total=await tx.automationEvent.count({where});
  const pages=Math.max(1,Math.ceil(total/pageSize)),current=Math.min(page,pages);
  const rows=total?await tx.automationEvent.findMany({where,select,take:pageSize,skip:(current-1)*pageSize,
   orderBy:[{state:'asc'},{createdAt:'asc'},{id:'asc'}]}):[];
  const owners=await authorisedOwners(tx,organizationId,rows);
  // Preserve the hand-off across navigation and refresh. A replay that is
  // interrupted or overdue moves back to the attention list above.
  const latest=await tx.automationEvent.findMany({where:{organizationId,replayCount:{gt:0},OR:[
   {state:'PENDING',availableAt:{gt:new Date(+now-3600000)}},{state:'PROCESSING',leaseUntil:{gt:now}},
   {state:{in:['DONE','CANCELLED']},finishedAt:{gte:new Date(+now-86400000)}}
  ]},orderBy:[{updatedAt:'desc'},{id:'asc'}],take:6,select:{id:true,state:true,updatedAt:true,connector:{select:{control:{select:{title:true}}}}}});
  const recent=latest.slice(0,5).map(row=>({id:row.id,title:row.connector.control.title,updatedAt:row.updatedAt.toISOString(),
   status:row.state==='DONE'?'Processed':row.state==='CANCELLED'?'Cancelled':row.state==='PROCESSING'?'Running':'Queued'}));
  return {organizationId,page:current,pages,total,recent,moreRecent:latest.length>5,items:rows.map(row=>({
   id:row.id,version:row.version,createdAt:row.createdAt.toISOString(),attempts:row.attempts,
   title:row.connector.control.title,status:row.state==='DEAD'?'Stopped':row.state==='PROCESSING'?'Interrupted':'Delayed',
   ...decision(row,owners.has(row.connector.configuredById))
  }))};
 },ADMIN);
}
