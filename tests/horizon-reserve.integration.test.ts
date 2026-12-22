import test from 'node:test';
import assert from 'node:assert/strict';
import {db} from '../lib/server/db';
import {collectReserve,preferFeed,reserveStatus} from '../lib/server/horizon-reserve';
import {PUBLISHERS,type HorizonReport} from '../lib/horizon/model';
import {POST} from '../app/api/internal/horizon-refresh/route';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';

function fixture(now:Date){
 const date=now.toISOString();
 const report:HorizonReport={format:'regpilot-horizon-v1',generatedAt:date,windowStart:new Date(+now-30*86400000).toISOString(),codeCommit:null,runId:null,previousAvailable:false,feeds:PUBLISHERS.map(p=>({id:p.id,state:'available',checkedAt:date,total:1,retrieved:1,reason:null})),items:[{id:'a'.repeat(32),revision:'b'.repeat(32),path:'/guidance/fictional-horizon',url:'https://www.gov.uk/guidance/fictional-horizon',title:'Fictional horizon publication',summary:'Fixture only.',documentType:'detailed_guide',kind:'Guidance',publisherIds:['mhra'],updatedAt:date,observedAt:date,firstSeenAt:date,discovery:'BASELINE'}],limitations:[],pipeline:{cadenceMinutes:60,durationMs:6,requests:12,retries:0,retentionLimited:false,history:[]}};
 return report;
}
test('independent collector handles concurrent claims, stale leases, corrupt cache, throttling and outage',async()=>{
 assert.equal((await POST(new Request('https://example.invalid'))).status,401);
 // Never initialise or change a pre-existing recovery schema.
 const sql=readFileSync('prisma/changes/horizon-reserve.sql','utf8').replace(/--[^\n]*/g,'').replace('CREATE SCHEMA IF NOT EXISTS','CREATE SCHEMA');
 await db.$transaction(async tx=>{for(const stmt of sql.split(';').map(x=>x.trim()).filter(x=>x&&x!=='BEGIN'&&x!=='COMMIT'))await tx.$executeRawUnsafe(stmt);});
 try{
  let count=0;
  const old=fixture(new Date(Date.now()-5*3600000));
  const invoke=()=>collectReserve(old,async(_prev,_fetch,date)=>{count++;await new Promise(r=>setTimeout(r,40));return fixture(date!);});
  const results=await Promise.all([invoke(),invoke(),invoke()]);
  assert.equal(count,1);assert.ok(results.some(r=>r.state==='collected'));
  const fresh=(await reserveStatus()).reserve!;
  assert.ok(fresh);assert.equal(preferFeed(old,fresh),fresh);
  assert.equal((await invoke()).state,'fresh');
  const unlock=()=>db.$executeRaw`UPDATE regpilot_recovery.horizon SET retry_at=NULL,last_attempt=NULL,expires=now()-interval '1 minute'`;
  await db.$executeRaw`UPDATE regpilot_recovery.horizon SET digest='incorrect'`;
  assert.equal((await reserveStatus()).reserve,null);
  await unlock();
  assert.equal((await collectReserve(old,async()=>{throw Error('provider outage')})).state,'failed');
  assert.equal((await invoke()).state,'deferred');
  assert.equal((await reserveStatus()).failures,1);
  await unlock();
  assert.equal((await collectReserve(old,async(_p,_f,d)=>{
   await db.$executeRaw`UPDATE regpilot_recovery.horizon SET lease=${randomUUID()}::uuid`;
   return fixture(d!);
  })).state,'superseded');
  await unlock();assert.equal((await invoke()).state,'collected');
  assert.equal((await reserveStatus()).failures,0);
 }finally{await db.$executeRaw`DROP SCHEMA regpilot_recovery CASCADE`;}
});
