import {catalogueHealth} from '../../../../lib/horizon/text-check';
import {validCronSecret} from '../../../../lib/cron-tick.mjs';
import {collectReserve,reserveEnabled,reserveStatus} from '../../../../lib/server/horizon-reserve';
import {readPublishedHorizon} from '../../../../lib/server/horizon-service';
import {reportState} from '../../../../lib/horizon/model';
import {reply} from '../../../../lib/server/intelligence-http';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=120;
export async function POST(request:Request){
 if(!validCronSecret(request.headers.get('authorization'),process.env.REGPILOT_HORIZON_REFRESH_SECRET))return reply({error:'Unauthorised'},401);
 if(!reserveEnabled())return reply({error:'Independent refresh disabled'},503);
 try{
  const primary=await readPublishedHorizon().catch(()=>null);
  const {state,report}=await collectReserve(primary);
  const texts=catalogueHealth(primary);
  const {failures,retryAt,leaseUntil,damaged}=await reserveStatus();
  const health=report?reportState(report):'unavailable';
  return reply({state,health,texts:texts.state,textCheckedAt:texts.checkedAt,generatedAt:report?.generatedAt,failures,retryAt,leaseUntil,damaged},
    state==='failed'||damaged||texts.state!=='current'||!['current','limited'].includes(health)?503:200);
 }catch{return reply({error:'Independent refresh unavailable'},503);}
}
