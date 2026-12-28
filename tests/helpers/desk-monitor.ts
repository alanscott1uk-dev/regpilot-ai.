import {randomUUID} from 'node:crypto';
import {db} from '../../lib/server/db';
import type {Observation} from '../../lib/connectors/observation';
import {claimConnector,executeConnector,saveConnector} from '../../lib/server/connector-service';
import type {assuranceFixture} from './assurance-fixture';

export const monitoringEnv={
 REGPILOT_WORKSPACE_ENABLED:'true',REGPILOT_CONNECTORS_ENABLED:'true',
 REGPILOT_CONNECTOR_ENCRYPTION_KEY:'ab'.repeat(32),SUPABASE_URL:'https://example.invalid',SUPABASE_PUBLISHABLE_KEY:'fixture'
};

export async function monitorFixture(x:Awaited<ReturnType<typeof assuranceFixture>>){
 const organizationId=x.a.id;
 const programme=await db.programmeImport.create({data:{organizationId,createdById:x.o.userId,inputHash:randomUUID(),method:'SEARCH',status:'ACCEPTED',evidenceManifest:[]}});
 const control=await db.managedControl.create({data:{organizationId,importId:programme.id,proposalKey:randomUUID(),
  title:'Review access permissions',description:'Fictional control',testProcedure:'Check access',theme:'security',
  ownerId:x.ed.userId,scheduledById:x.o.userId,intervalDays:30,nextReviewAt:new Date()}});
 const config={provider:'GITHUB',repository:'fictional/example',branch:'main',controlId:control.id,version:0,
  token:'github_pat_'+'x'.repeat(32),enabled:true,intervalHours:24};
 const connector=await saveConnector(x.o,config);
 const connectorId=connector.id;
 async function collect(status:'FAIL'|'UNKNOWN'|'PASS',override:Partial<Observation>={},deferAutomation=false){
  await db.evidenceConnector.update({where:{id:connectorId},data:{nextRunAt:new Date(0)}});
  const job=await claimConnector();
  if(job?.id!==connectorId)throw Error('Use an isolated test database');
  const sample:Observation={engine:'permissions-fixture-1',sourceUrl:'https://example.invalid/policy',
   capturedAt:new Date().toISOString(),checks:[{id:'access',label:'Access approval',status,observed:status,
    nextStep:'Remove the unexpected access and check the permissions again.'}],limitations:['Fictional fixture'],...override};
  await executeConnector(job,async()=>sample,{deferAutomation});
  return db.connectorRun.findFirstOrThrow({where:{organizationId,connectorId},orderBy:[{capturedAt:'desc'},{id:'desc'}]});
 }
 const first=await collect('FAIL');
 const task=await db.obligation.findFirstOrThrow({where:{organizationId,connectorId,controlId:control.id}});
 return {collect,first,task,connectorId,control,config};
}
