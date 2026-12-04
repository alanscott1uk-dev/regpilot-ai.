import {validCronSecret} from '../../../../lib/cron-tick.mjs';
import {db} from '../../../../lib/server/db';
import {workspaceConfigured} from '../../../../lib/server/ai-auth';
import {monitoringRuntimeStatus} from '../../../../lib/server/monitoring-runtime-status';
import {evaluateReadiness} from '../../../../lib/server/readiness.mjs';
import {reply} from '../../../../lib/server/intelligence-http';

export const runtime='nodejs';
export const dynamic='force-dynamic';

/** Used by an authenticated external uptime monitor. Never expose tenant data. */
export async function GET(request:Request) {
 if(!validCronSecret(request.headers.get('authorization'),process.env.CRON_SECRET))
  return reply({ok:false,error:'Unauthorized'},401);
 let database:'healthy'|'unavailable'='unavailable';
 try {const rows=await db.$queryRaw<Array<{up:number}>>`SELECT 1 AS up`;
  if(rows.length===1&&Number(rows[0].up)===1)database='healthy';
 }catch{}
 let monitoring='unverified';
 if(database==='healthy'){
  try {
   const result=await monitoringRuntimeStatus();
   monitoring=result.state;
  }catch{}
 }
 const status=evaluateReadiness({
  database,workspace:workspaceConfigured(),monitoring,
  requireMonitoring:process.env.REGPILOT_REQUIRE_MONITORING_READY==='true'
 });
 return reply({ok:status.ready,...status},status.ready?200:503);
}
