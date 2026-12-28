import {Prisma} from '@prisma/client';
import {db} from './db';

type Cause='lockDeferrals'|'statementDeferrals'|'poolDeferrals'|'deadlineDeferrals';
export function queueTimings(){
 return {maxClaimMs:0,maxAdmissionMs:0,maxQueryMs:0,lockDeferrals:0,statementDeferrals:0,poolDeferrals:0,deadlineDeferrals:0};
}
export type QueueTimings=ReturnType<typeof queueTimings>;
class OutOfTime extends Error{}
function cause(error:unknown,entered:boolean):Cause|null{
 if(error instanceof OutOfTime)return 'deadlineDeferrals';
 if(!(error instanceof Prisma.PrismaClientKnownRequestError))return null;
 if(error.code==='P2024'||(!entered&&error.code==='P2028'&&/start a transaction in the given time/i.test(error.message)))return 'poolDeferrals';
 if(error.code==='P2010'&&error.meta?.code==='55P03')return 'lockDeferrals';
 if(error.code==='P2010'&&error.meta?.code==='57014'&&/statement timeout/i.test(String(error.meta?.message)))return 'statementDeferrals';
 return null;
}

// Bound a single database operation, not the handler that consumes a lease.
// A late query throws inside the transaction so its writes roll back. A
// JavaScript timeout racing a raw query could leave an unobserved claim.
export async function queueQuery<T>(query:(tx:Prisma.TransactionClient)=>Promise<T>,deadline=Date.now()+3000,timing=queueTimings()):Promise<T|null>{
 const start=performance.now(),budget=Math.min(3000,deadline-Date.now());
 const remaining=()=>Math.floor(Math.min(deadline-Date.now(),budget-(performance.now()-start)));
 let entered=false;
 try{
  if(remaining()<1)throw new OutOfTime();
  return await db.$transaction(async tx=>{
   entered=true;
   timing.maxAdmissionMs=Math.max(timing.maxAdmissionMs,Math.round(performance.now()-start));
   const ms=remaining();
   if(ms<1)throw new OutOfTime();
   // Settings are local to this transaction. Respect tighter operator limits.
   await tx.$queryRaw`SELECT
    set_config('lock_timeout',LEAST(NULLIF(EXTRACT(EPOCH FROM current_setting('lock_timeout')::interval)*1000,0),${Math.min(ms,350)}::int)::int::text,true),
    set_config('statement_timeout',LEAST(NULLIF(EXTRACT(EPOCH FROM current_setting('statement_timeout')::interval)*1000,0),${Math.min(ms,2000)}::int)::int::text,true)`;
   if(remaining()<1)throw new OutOfTime();
   const sent=performance.now();
   try{
    const result=await query(tx);
    if(remaining()<1)throw new OutOfTime();
    return result;
   }finally{
    timing.maxQueryMs=Math.max(timing.maxQueryMs,Math.round(performance.now()-sent));
   }
  },{maxWait:Math.max(1,Math.min(800,remaining())),timeout:3500});
 }catch(error){
  const reason=cause(error,entered);
  if(!reason)throw error;
  timing[reason]++;
  return null;
 }finally{
  const elapsed=Math.round(performance.now()-start);
  if(!entered)timing.maxAdmissionMs=Math.max(timing.maxAdmissionMs,elapsed);
  timing.maxClaimMs=Math.max(timing.maxClaimMs,elapsed);
 }
}
