import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {assessQueueHealth,queueKinds,DEFAULT_QUEUE_LAG_MS,EXPIRED_LEASE_GRACE_MS} from '../lib/server/queue-health.mjs';
const MAX_BYTES=16384,MAX_AGE=120000;
function expectedKinds(expected){
 if(!Array.isArray(expected)||!expected.length||new Set(expected).size!==expected.length||
    expected.some(k=>!queueKinds.includes(k)))throw Error('INVALID_EXPECTED_QUEUES');
 return expected;
}
export function assessOperationsResponse(status,data,expected,now=Date.now()){
 const required=expectedKinds(expected),issues=[];
 if(status!==200)issues.push('HTTP_'+status);
 try{
  if(!data||!Array.isArray(data.queues)||typeof data.observedAt!=='string')throw Error();
  const observed=Date.parse(data.observedAt);
  if(!Number.isFinite(observed)||observed>now+60000||now-observed>MAX_AGE)issues.push('STALE_OBSERVATION');
  if(data.maxLagMs!==DEFAULT_QUEUE_LAG_MS||data.leaseGraceMs!==EXPIRED_LEASE_GRACE_MS)issues.push('THRESHOLD_MISMATCH');
  const enabled=Object.fromEntries(data.queues.map(q=>[q.kind,q.enabled]));
  const computed=assessQueueHealth(data.queues,enabled,new Date(now));
  if(data.state!==computed.state||data.ok!==computed.ok||data.queues.some(q=>q.state!==computed.queues.find(c=>c.kind===q.kind)?.state))issues.push('INCONSISTENT_OBSERVATION');
  for(const kind of required){
   const q=computed.queues.find(x=>x.kind===kind);
   if(!q?.enabled)issues.push(kind.toUpperCase()+'_DISABLED');
  }
  for(const q of computed.queues.filter(x=>x.enabled))for(const problem of q.issues)issues.push(q.kind.toUpperCase()+'_'+problem);
  if(!computed.ok)issues.push('OPERATIONS_UNHEALTHY');
 }catch{issues.push('INVALID_OBSERVATION');}
 return {ok:issues.length===0,checkedAt:new Date(now).toISOString(),issues};
}
async function boundedJson(response){
 const reader=response.body?.getReader();if(!reader)throw Error('EMPTY_BODY');
 let bytes=0;const chunks=[];
 try{while(true){const {done,value}=await reader.read();if(done)break;bytes+=value.length;if(bytes>MAX_BYTES)throw Error('OVERSIZED_BODY');chunks.push(Buffer.from(value));}}
 finally{await reader.cancel().catch(()=>{});}
 return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
export async function probeOperationsHealth({url,secret,expected},fetcher=fetch,now=Date.now){
 expectedKinds(expected);
 const target=new URL(url);
 if(target.protocol!=='https:'||target.username||target.password||target.hash||target.search||target.pathname!=='/api/internal/operations-health')throw Error('INVALID_TARGET');
 if(typeof secret!=='string'||!/^[A-Za-z0-9_-]{32,256}$/.test(secret))throw Error('INVALID_READ_ONLY_SECRET');
 try{
  const response=await fetcher(target.toString(),{method:'GET',redirect:'error',cache:'no-store',headers:{accept:'application/json',authorization:'Bearer '+secret},signal:AbortSignal.timeout(15000)});
  if(response.url&&response.url!==target.toString())throw Error('TARGET_MISMATCH');
  let data;
  try{data=await boundedJson(response);}catch{return {ok:false,checkedAt:new Date(now()).toISOString(),issues:['HTTP_'+response.status,'INVALID_BODY']};}
  return assessOperationsResponse(response.status,data,expected,now());
 }catch{return {ok:false,checkedAt:new Date(now()).toISOString(),issues:['PROBE_FAILED']};}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const result=await probeOperationsHealth({url:process.env.REGPILOT_OPERATIONS_HEALTH_URL,
  secret:process.env.REGPILOT_OPERATIONS_HEALTH_SECRET,expected:(process.env.REGPILOT_OPERATIONS_EXPECTED_QUEUES??'').split(',').map(x=>x.trim()).filter(Boolean)})
  .catch(()=>({ok:false,issues:['INVALID_CONFIGURATION']}));
 console.log(JSON.stringify(result));if(!result.ok)process.exitCode=1;
}
