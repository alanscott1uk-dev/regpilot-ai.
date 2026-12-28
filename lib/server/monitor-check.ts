import {taskIncludesRun} from './connector-task-observations';
import type {Prisma} from '@prisma/client';
import {z} from 'zod';
import {connectorHealth} from '../connectors/health-dashboard.mjs';
import {isTemperatureLogger} from '../connectors/record-catalogue';
import {hashValue} from '../regulatory/intelligence';
import {connectorProviderEnabled} from './connector-flags';
import {verifiedObservation} from './connector-observation';
import {connectorScopeHash} from './connector-verification';
import {loggerReadingCurrent} from './logger-calibration';
import {ADMIN,requireMember} from './workspace-member';
import {IntelligenceError} from './workspace-error';

const digest=z.string().regex(/^[a-f0-9]{64}$/);
export const monitorProofSchema=z.object({
 connectorId:z.uuid(),controlId:z.uuid(),linkId:z.uuid().nullable(),runId:z.uuid(),scopeHash:digest,
 version:z.number().int().positive(),eventRevision:z.number().int().nonnegative(),
 resultHash:digest,signalHash:digest,coverageHash:digest,checkCount:z.number().int().positive(),
 capturedAt:z.iso.datetime(),sourceAt:z.iso.datetime(),expiresAt:z.iso.datetime()
});
export type MonitorProof=z.infer<typeof monitorProofSchema>;
type Task={id:string;connectorId:string|null;controlId:string|null;category:string};
type State='FAIL'|'UNKNOWN'|'STALE'|'MISSING'|'UNVERIFIED'|'ACCESS'|'PENDING'|'SCOPE'|'PASS';
type Reading={label:string;status:string;nextStep:string};
export type MonitorCheck={
 state:State;title:string;message:string;capturedAt:string|null;expiresAt:string|null;
 failed:number;unknown:number;total:number;findings:Reading[];proof:MonitorProof|null;
 request:{id:string;version:number;after:string}|null;
};
export const monitoredTask=(t:Task)=>!!t.connectorId&&t.category==='Automated evidence follow-up';
type Tx=Prisma.TransactionClient;
const details=(d:Prisma.JsonValue|undefined)=>d&&typeof d==='object'&&!Array.isArray(d)?d:{};
const projection={id:true,resultHash:true,signalHash:true,result:true,capturedAt:true,configVersion:true,outcome:true};
const coverage=(engine:string,ids:string[])=>hashValue({engine,checks:[...ids].sort()});

// Always follow the task's original connection. Never search backwards for a passing sample.
export async function monitorCheck(tx:Tx,organizationId:string,task:Task):Promise<MonitorCheck|null>{
 if(!monitoredTask(task))return null;
 const {connectorId,controlId}=task;
 const view:MonitorCheck={state:'SCOPE',title:'Check the connection',message:'Ask an administrator to check the link between this task and its control.',
  capturedAt:null,expiresAt:null,failed:0,unknown:0,total:0,findings:[],proof:null,request:null};
 if(!connectorId||!controlId)return view;
 const row=await tx.evidenceConnector.findFirst({where:{id:connectorId,organizationId},select:{
  id:true,organizationId:true,controlId:true,configuredById:true,provider:true,repository:true,branch:true,
  version:true,enabled:true,failureCode:true,intervalHours:true,lastSuccessAt:true,eventRevision:true,collectedEventRevision:true,
  leaseToken:true,nextRunAt:true,control:{select:{enabled:true}},
  controlLinks:{where:{organizationId,controlId,control:{enabled:true}},select:{id:true,createdAt:true}},
  runs:{where:{organizationId},orderBy:[{capturedAt:'desc'},{id:'desc'}],take:1,select:projection}
 }});
 if(!row||!row.control.enabled||(controlId!==row.controlId&&!row.controlLinks.length))return view;
 if(row.provider==='WORKFORCE_LEAVER')return null; // Uses its own multi-system verification.
 const stop=(state:State,title:string,message:string):MonitorCheck=>({...view,state,title,message});
 const scopeHash=connectorScopeHash(row),linkId=row.controlLinks[0]?.id??null;
 const origin=await tx.auditEvent.findFirst({where:{organizationId,entityType:'Obligation',entityId:task.id,action:'connector.task_opened'},select:{details:true}});
 const anchor=details(origin?.details);
 if(origin&&(anchor.scopeHash!==scopeHash||anchor.controlId!==controlId||anchor.connectorId!==connectorId))
  return stop('SCOPE','The target changed','The current connection checks a different target. Review the original task with an administrator.');
 const run=row.runs[0],reading=verifiedObservation(run);
 const now=Date.now(),available=connectorProviderEnabled(row.provider);
 if(!row.enabled||!available)return stop('ACCESS','Collection is paused','Ask an administrator to restore the connection before checking again.');
 try{await requireMember(tx,{organizationId,userId:row.configuredById,role:'ADMIN'},ADMIN);}
 catch(e){if(e instanceof IntelligenceError&&e.status===403)return stop('ACCESS','The connection needs a new owner','Ask an administrator to reconnect this source.');throw e;}
 if(row.leaseToken)return stop('PENDING','Checking this source','A collection is in progress or waiting for recovery. Wait for the result.');
 if(['CREDENTIAL_REJECTED','PERMISSION_REVOKED'].includes(row.failureCode||''))return stop('ACCESS','Access was refused','Ask an administrator to restore the source permissions and collect again.');
 if(+row.nextRunAt<=now&&await tx.auditEvent.findFirst({where:{organizationId,entityType:'EvidenceConnector',entityId:connectorId,
  action:'connector.manual_due',details:{path:['due'],equals:row.nextRunAt.toISOString()}},select:{id:true}}))
  return stop('PENDING','Check requested','The request is queued. Wait for the collection service to return a result.');
 const earliest=Math.max((row.lastSuccessAt?.getTime()??0)+300000,row.failureCode==='RATE_LIMITED'?+row.nextRunAt:0);
 view.request={id:connectorId,version:row.version,after:new Date(earliest).toISOString()};
 if(row.failureCode)return stop('MISSING','Collection failed','Check the connection and request a fresh reading. The last successful result cannot confirm recovery.');
 if(row.eventRevision!==row.collectedEventRevision)return stop('PENDING','A change is waiting','A newer event is waiting for collection. Check the source again.');
 if(!run||!row.lastSuccessAt)return stop('MISSING','No reading yet','Collect a reading before deciding whether this issue is resolved.');
 if(row.controlLinks[0]&&controlId!==row.controlId&&row.controlLinks[0].createdAt>run.capturedAt)
  return stop('STALE','Check the newly linked control','Get a reading taken after this connection was linked to the control.');
 if(!reading||run.configVersion!==row.version)return stop('UNVERIFIED','Reading needs verification','The reading or its configuration could not be verified. Collect again.');
 const receipt=await tx.auditEvent.findFirst({where:{organizationId,entityType:'EvidenceConnector',entityId:connectorId,
  action:'connector.evidence_collected'},orderBy:[{createdAt:'desc'},{id:'desc'}],select:{details:true}});
 const collected=details(receipt?.details);
 if(collected.runId!==run.id||collected.scopeHash!==scopeHash||collected.resultHash!==run.resultHash||collected.configVersion!==row.version||collected.outcome!==run.outcome)
  return stop('UNVERIFIED','Missing collection proof','The reading could not be matched to a collection for this target. Collect again.');
 const sourceAt=reading.capturedAt,capturedAt=run.capturedAt.toISOString(),lastSuccessAt=row.lastSuccessAt.toISOString();
 const [health]=connectorHealth([{...row,lastSuccessAt,lastCapturedAt:capturedAt,sourceCapturedAt:sourceAt,integrityValid:true,
  observedVersion:run.configVersion,lastOutcome:run.outcome}],now).items;
 if(health.status==='untrusted')return stop('UNVERIFIED','Check the reading time','The timing or collection interval could not be verified. Check the source clock and collect again.');
 view.capturedAt=sourceAt;
 view.expiresAt=new Date(Math.min(+row.lastSuccessAt,+run.capturedAt,Date.parse(sourceAt))+row.intervalHours*3600000).toISOString();
 if(health.status==='stale'||isTemperatureLogger(row.provider)&&!await loggerReadingCurrent(tx,row,reading,now))
  return stop('STALE','A fresh reading is needed','The evidence has expired or the instrument review needs checking. Collect a current reading.');
 view.failed=reading.checks.filter(c=>c.status==='FAIL').length;
 view.unknown=reading.checks.filter(c=>c.status==='UNKNOWN').length;
 view.total=reading.checks.length;
 view.findings=reading.checks.filter(c=>c.status!=='PASS').sort((a,b)=>Number(b.status==='FAIL')-Number(a.status==='FAIL'))
  .slice(0,5).map(({label,status,nextStep})=>({label,status,nextStep}));
 if(view.failed)return stop('FAIL',view.failed===1?'One check failed':view.failed+' checks failed','Fix the issue in the source system, then request a new reading.');
 if(view.unknown||!view.total)return stop('UNKNOWN','Some checks are missing','Restore the missing information and check again. An unknown result cannot confirm recovery.');
 if(health.status!=='observed')return stop('UNVERIFIED','Check the source','A current result is required.');
 // When a prior failed check disappears, a passing result for a different check cannot settle it.
 const first=await tx.auditEvent.findFirst({where:{organizationId,entityType:'ConnectorTaskEvidence',entityId:task.id,action:'connector.task_observation'},
  orderBy:[{createdAt:'asc'},{id:'asc'}],select:{details:true}});
 if(anchor.runId&&anchor.runId!==details(first?.details).runId)
  return stop('UNVERIFIED','Check the original reading','The original task evidence is missing. Ask an administrator to investigate.');
 if(first){
  const ref=details(first.details);
  const original=typeof ref.runId==='string'&&z.uuid().safeParse(ref.runId).success?
   await tx.connectorRun.findFirst({where:{organizationId,connectorId,id:ref.runId},select:projection}):null;
  const before=verifiedObservation(original);
  if(!original||!before||!await taskIncludesRun(tx,{id:task.id,organizationId,connectorId,controlId},original))
   return stop('UNVERIFIED','Check the original reading','The original task evidence could not be verified. Ask an administrator to investigate.');
  if(!origin){
   const old=await tx.auditEvent.findFirst({where:{organizationId,entityType:'EvidenceConnector',entityId:connectorId,
    action:'connector.evidence_collected',details:{path:['runId'],equals:original.id}},select:{details:true}});
   if(details(old?.details).scopeHash!==scopeHash||details(old?.details).resultHash!==original.resultHash)
    return stop('SCOPE','Confirm the original target','The current target could not be matched to the original collection.');
  }
  // A second failure may be newer than the trigger. A delayed provider response must not undo it.
  const latestProblem=await tx.connectorRun.findFirst({where:{organizationId,connectorId,outcome:{not:'OBSERVED'},
   capturedAt:{gte:original.capturedAt}},orderBy:[{capturedAt:'desc'},{id:'desc'}],select:projection});
  const adverse=latestProblem?verifiedObservation(latestProblem):null;
  if(latestProblem&&!adverse)
   return stop('UNVERIFIED','Check the last problem','The most recent problem reading could not be verified. Ask an administrator to investigate.');
  const relevant=adverse?[before,adverse]:[before];
  if(relevant.some(sample=>sample.checks.some(c=>c.status!=='PASS')&&Date.parse(sourceAt)<=Date.parse(sample.capturedAt)))
   return stop('STALE','A newer reading is needed','The source reported data from before the issue was fixed. Check the source time and collect again.');
  const ids=new Set(reading.checks.map(c=>c.id));
  if(relevant.some(sample=>sample.engine!==reading.engine||sample.checks.some(c=>c.status!=='PASS'&&!ids.has(c.id))))
   return stop('SCOPE','The checks changed','The current result does not cover the original checks. Confirm the collection method and scope with an administrator.');
 }
 view.proof={connectorId,controlId,linkId,runId:run.id,scopeHash,version:row.version,eventRevision:row.collectedEventRevision,
  resultHash:run.resultHash,signalHash:run.signalHash,coverageHash:coverage(reading.engine,reading.checks.map(c=>c.id)),
  checkCount:view.total,capturedAt,sourceAt,expiresAt:view.expiresAt};
 return stop('PASS','Latest checks passed','The connection checks passed. Review the supporting files before recording completion.');
}

export async function storedMonitorIntact(tx:Tx,organizationId:string,proof:MonitorProof){
 const run=await tx.connectorRun.findFirst({where:{organizationId,connectorId:proof.connectorId,id:proof.runId},select:projection});
 const observation=verifiedObservation(run);
 return !!run&&!!observation&&run.outcome==='OBSERVED'&&run.resultHash===proof.resultHash&&run.signalHash===proof.signalHash&&
  run.configVersion===proof.version&&run.capturedAt.toISOString()===proof.capturedAt&&observation.capturedAt===proof.sourceAt;
}
