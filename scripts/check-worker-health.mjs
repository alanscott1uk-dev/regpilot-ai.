// Independent read-only watchdog. Do not print URLs, headers or response bodies:
 // those may contain tokens. The endpoint returns operational aggregates only.
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';

const DEFAULT_URL='https://regpilot-ai-qnx6-git-feature-traceabil-2f0b3f-alanscott1uk-5933.vercel.app/api/worker/health';
const MAX_BYTES=8192;
const MAX_FUTURE_MS=60000;

export function assessWorkerHealth(status, data, now=Date.now()) {
 const state=typeof data?.state==='string'&&/^[a-z-]{1,30}$/.test(data.state)?data.state:'invalid';
 const capacity=data?.capacity;
 const slots=Array.isArray(data?.slots)?data.slots:[];
 const recent=(value,minutes)=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&
   Date.parse(value)<=now+MAX_FUTURE_MS&&now-Date.parse(value)<=minutes*60000;
 const staleMinutes=Number.isInteger(data?.staleAfterMinutes)&&data.staleAfterMinutes>0&&data.staleAfterMinutes<=180?
   data.staleAfterMinutes:90;
 const issues=[];
 if(status!==200)issues.push('HTTP_'+status);
 if(data?.ok!==true||!['completed','running'].includes(state))issues.push('STATE_'+state);
 const slotIds=new Set(slots.map(x=>x?.slot));
 if(!Number.isInteger(capacity)||capacity<1||capacity>8||slots.length!==capacity||
    slotIds.size!==capacity||slots.some(x=>!Number.isInteger(x?.slot)||x.slot<0||x.slot>=capacity))
  issues.push('INVALID_SLOTS');
 if(!recent(data?.lastStartedAt,staleMinutes))issues.push('MISSING_OR_STALE_HEARTBEAT');
 if(!recent(data?.lastSuccessfulAt,staleMinutes))issues.push('MISSING_OR_STALE_SUCCESS');
 if(slots.some(x=>!['completed','running'].includes(x?.state)))issues.push('UNHEALTHY_SLOT');
 if(slots.some(x=>!recent(x?.lastStartedAt,staleMinutes)))issues.push('SLOT_HEARTBEAT_STALE');
 if(slots.some(x=>!recent(x?.lastSuccessfulAt,staleMinutes)))issues.push('SLOT_SUCCESS_STALE');
 if(!Number.isSafeInteger(data?.attention?.sources)||data.attention.sources<0||
    !Number.isSafeInteger(data?.attention?.connectors)||data.attention.connectors<0)
  issues.push('INVALID_ATTENTION');
 if((data?.attention?.sources??0)>0)issues.push('SOURCE_ATTENTION');
 if((data?.attention?.connectors??0)>0)issues.push('CONNECTOR_ATTENTION');
 if((data?.deliveries?.dead??0)>0)issues.push('DEAD_DELIVERIES');
 return {ok:issues.length===0,state,capacity:Number.isInteger(capacity)?capacity:null,
   checkedAt:new Date(now).toISOString(),issues};
}

async function readBounded(response) {
 const reader=response.body?.getReader();
 if(!reader)throw Error('EMPTY_BODY');
 const chunks=[];let bytes=0;
 try {while(true){const {done,value}=await reader.read();if(done)break;
   bytes+=value.length;if(bytes>MAX_BYTES)throw Error('OVERSIZED_BODY');chunks.push(Buffer.from(value));}}
 finally {await reader.cancel().catch(()=>{});}
 try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}
 catch {throw Error('INVALID_JSON');}
}
export async function probeWorkerHealth(url,fetcher=fetch,wait=ms=>new Promise(r=>setTimeout(r,ms)),now=Date.now) {
 const target=new URL(url);
 if(target.protocol!=='https:'||target.username||target.password||target.hash||target.search||
    target.pathname!=='/api/worker/health')throw Error('INVALID_HEALTH_TARGET');
 let last=null;
 for(let attempt=0;attempt<2;attempt++){
  try {
   const response=await fetcher(target.toString(),{method:'GET',cache:'no-store',redirect:'error',
     headers:{accept:'application/json'},signal:AbortSignal.timeout(12000)});
   if(response.url&&response.url!==target.toString())throw Error('TARGET_MISMATCH');
   const payload=await readBounded(response);
   last=assessWorkerHealth(response.status,payload,now());
   if(last.ok)return last;
  } catch(error) {
   const code=typeof error?.message==='string'&&/^(EMPTY_BODY|OVERSIZED_BODY|INVALID_JSON|TARGET_MISMATCH)$/.test(error.message)?
     error.message:'FETCH_FAILED';
   last={ok:false,state:'unavailable',capacity:null,checkedAt:new Date(now()).toISOString(),issues:[code]};
  }
  if(attempt===0)await wait(1500);
 }
 return last;
}
const direct=process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url);
if(direct){
 const result=await probeWorkerHealth(process.env.REGPILOT_WORKER_HEALTH_URL||DEFAULT_URL)
   .catch(()=>({ok:false,state:'unavailable',issues:['INVALID_CONFIGURATION']}));
 console.log(JSON.stringify(result));
 if(!result.ok)process.exitCode=1;
}
