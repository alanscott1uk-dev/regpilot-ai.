// Disposable child process. Constrain the real Prisma pool before the first query.
import assert from 'node:assert/strict';
import {db} from '../../lib/server/db';
import {queueQuery,queueTimings} from '../../lib/server/queue-budget';

async function check(){
 const url=new URL(process.env.DATABASE_URL!);
 assert.ok(['127.0.0.1','localhost','[::1]'].includes(url.hostname));
 assert.equal(url.searchParams.get('connection_limit'),'1');
 let signal!:()=>void,release!:()=>void;
 const entered=new Promise<void>(r=>{signal=r;}),hold=new Promise<void>(r=>{release=r;});
 const occupied=db.$transaction(async tx=>{await tx.$queryRaw`SELECT 1`;signal();await hold;});
 try{
  await Promise.race([entered,occupied]);
  let started=false;
  const timing=queueTimings();
  const result=await queueQuery(async()=>{started=true;return 1;},Date.now()+2000,timing);
  assert.equal(result,null);assert.equal(started,false);assert.equal(timing.poolDeferrals,1);
 }finally{release();await occupied;}
 const now=await queueQuery(async tx=>{await tx.$queryRaw`SELECT 1`;return true;});
 assert.equal(now,true);
}
check().finally(()=>db.$disconnect());
