import {assuranceFixture} from '../tests/helpers/assurance-fixture';
import {transaction} from '../lib/server/intelligence-service';
import {pendingActions} from '../lib/server/action-review';
import {horizonWorkspace} from '../lib/server/horizon-service';
import {reviewCapacity} from '../lib/server/review-capacity';
import {morningDesk} from '../lib/server/morning-service';
(async()=>{
 const url=new URL(process.env.DATABASE_URL??'');
 if(!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||process.env.NODE_ENV==='production'||process.env.VERCEL)
  throw Error('Choose a disposable local test database.');
 const f=await assuranceFixture(),ctx=f.ad;
 try{
 const jobs=[()=>pendingActions(ctx),()=>reviewCapacity(ctx),()=>horizonWorkspace(ctx),()=>morningDesk(ctx,async()=>({report:null,primary:null}))];
 await Promise.all(jobs.map(x=>x()));
 const times:number[]=[];let before=0;
 for(let i=0;i<5;i++){
  let signal!:()=>void;const ready=new Promise<void>(r=>signal=r);let released=false;
  const writer=transaction(f.o,async tx=>{await tx.obligation.update({where:{id:f.task.id},data:{title:'Editing '+i}});signal();await new Promise(r=>setTimeout(r,450));released=true;});
  await Promise.race([ready,writer]);const t=performance.now();
  await Promise.all(jobs.map(async job=>{await job();times.push(Math.round(performance.now()-t));if(!released)before++;}));
  await writer;
 }
 times.sort((a,b)=>a-b);console.log(JSON.stringify({durationMs:times,completedDuringWrite:before,p50Ms:times[9],p95Ms:times[18],writerHoldMs:450}));
 }finally{await f.cleanup();}
})().catch(e=>{console.error(e);process.exitCode=1});
