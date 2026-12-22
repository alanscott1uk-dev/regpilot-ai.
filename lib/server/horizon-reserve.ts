import {createHash,randomUUID} from 'node:crypto';
import {gzipSync,gunzipSync} from 'node:zlib';
import {db} from './db';
import {collectHorizon} from '../horizon/collector';
import {MAX_REPORT_BYTES,reportState,validateReport,type HorizonReport} from '../horizon/model';

type Row={collected:Date|null;packed:Uint8Array|null;digest:string|null;failures:number;retry_at:Date|null;expires:Date|null};
const hash=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
const enabled=()=>process.env.REGPILOT_HORIZON_RESERVE==='true'&&process.env.VERCEL_ENV!=='preview';
export const reserveEnabled=enabled;
export async function reserveStatus(){
 const [row]=await db.$queryRaw<Row[]>`SELECT collected, packed, digest, failures, retry_at, expires FROM regpilot_recovery.horizon WHERE singleton`;
 if(!row)throw Error('Missing recovery state');
 let reserve:HorizonReport|null=null;
 if(row.packed&&row.collected&&row.digest===hash(row.packed)){
  try{
   const data=validateReport(JSON.parse(gunzipSync(row.packed,{maxOutputLength:MAX_REPORT_BYTES}).toString()));
   if(Date.parse(data.generatedAt)===+row.collected&&!data.collectionMode&&data.pipeline)reserve=data;
  }catch{/* Keep the primary feed independent of a damaged cache. */}
 }
 return {reserve,damaged:!!row.packed&&!reserve,failures:row.failures,retryAt:row.retry_at,leaseUntil:row.expires};
}
export function preferFeed(primary:HorizonReport|null,reserve:HorizonReport|null,now=Date.now()){
 if(!primary)return reserve;
 if(!reserve)return primary;
 // A partial recovery must never hide a more complete fresh feed.
 const quality=(r:HorizonReport)=>({stale:0,degraded:1,limited:2,current:3})[reportState(r,now)];
 const delta=quality(reserve)-quality(primary);
 return delta>0||(!delta&&Date.parse(reserve.generatedAt)>Date.parse(primary.generatedAt))?reserve:primary;
}
export async function collectReserve(primary:HorizonReport|null,collect=collectHorizon){
 const old=await reserveStatus(),previous=preferFeed(primary,old.reserve);
 if(previous&&reportState(previous)==='current'&&Date.now()-Date.parse(previous.generatedAt)<55*60000)return {state:'fresh',report:previous};
 const lease=randomUUID();
 const claim=await db.$executeRaw`UPDATE regpilot_recovery.horizon SET lease=${lease}::uuid,
   expires=now()+interval '130 seconds',last_attempt=now()
   WHERE singleton AND (expires IS NULL OR expires<=now()) AND (retry_at IS NULL OR retry_at<=now())
   AND (last_attempt IS NULL OR last_attempt<now()-interval '2 minutes')`;
 if(!claim)return {state:'deferred',report:previous};
 try{
  const now=new Date(),commit=process.env.VERCEL_GIT_COMMIT_SHA;
  const budget=AbortSignal.timeout(85000);
  const limited:typeof fetch=(input,init)=>fetch(input,{...init,signal:init?.signal?AbortSignal.any([init.signal,budget]):budget});
  const report=validateReport(await collect(previous,limited,now,{codeCommit:commit&&/^[0-9a-f]{40}$/.test(commit)?commit:null,runId:null}));
  if(budget.aborted||!report.pipeline||report.collectionMode||report.generatedAt!==now.toISOString()||
     !report.feeds.some(f=>f.state==='available'&&f.checkedAt===report.generatedAt)||
     !report.items.some(i=>i.observedAt===report.generatedAt))throw Error('No current observations');
  if(preferFeed(old.reserve,report)!==report)throw Error('Existing snapshot more complete');
  report.limitations.unshift('Independent recovery collection. Original publisher checks are listed below.');
  const bytes=Buffer.from(JSON.stringify(validateReport(report)));
  if(bytes.length>MAX_REPORT_BYTES)throw Error('Oversize report');
  const packed=gzipSync(bytes);
  const updated=await db.$executeRaw`UPDATE regpilot_recovery.horizon SET packed=${packed}, digest=${hash(packed)},
    collected=${now},lease=NULL,expires=NULL,retry_at=NULL,failures=0
    WHERE singleton AND lease=${lease}::uuid AND expires>now() AND (collected IS NULL OR collected<${now})`;
  if(!updated)return {state:'superseded',report:preferFeed(primary,(await reserveStatus()).reserve)};
  return {state:'collected',report:preferFeed(primary,report)};
 }catch{
  await db.$executeRaw`UPDATE regpilot_recovery.horizon SET failures=LEAST(30,failures+1),
   retry_at=now()+interval '1 minute'*LEAST(60,5*power(2,LEAST(4,failures))),lease=NULL,expires=NULL
   WHERE singleton AND lease=${lease}::uuid`;
  return {state:'failed',report:previous};
 }
}

export async function resilientRead(load:()=>Promise<HorizonReport>){
 if(!enabled())return load();
 const [primary,local]=await Promise.all([load().catch(()=>null),reserveStatus().catch(()=>null)]);
 let report=preferFeed(primary,local?.reserve??null);
 // Interactive safety net. Scheduled refresh runs separately even with no interactive traffic.
 if(local&&(!report||reportState(report)==='stale')){
  try{report=(await collectReserve(primary)).report;}catch{/* Return honest stale state. */}
 }
 if(!report)throw Error('No verified horizon snapshot available');
 return report;
}
