import {validCronSecret} from '../../../../lib/cron-tick.mjs';
import {queueOperationalHealth} from '../../../../lib/server/queue-observability';
import {reply} from '../../../../lib/server/intelligence-http';

export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=30;

// Separate read-only credential: the monitoring agent must not be able to invoke work.
export async function GET(request:Request){
 const secret=process.env.REGPILOT_OPERATIONS_HEALTH_SECRET;
 if(!secret||secret===process.env.CRON_SECRET||secret===process.env.REGPILOT_MONITOR_SECRET)
  return reply({ok:false,error:'Operations monitoring unavailable'},503);
 if(!validCronSecret(request.headers.get('authorization'),secret))
  return reply({ok:false,error:'Unauthorised'},401);
 try{
  const result=await queueOperationalHealth();
  return reply(result,result.ok?200:503);
 }catch{
  return reply({ok:false,state:'unavailable',error:'Queue observation unavailable'},503);
 }
}
