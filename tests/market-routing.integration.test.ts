import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {assuranceFixture,rejects} from './helpers/assurance-fixture';
import {changeMarketRouting,marketRoutingWorkspace} from '../lib/server/market-routing-review';
import type {collectMarketSample} from '../lib/server/market-source-sample';

test('market routing retains complete samples, hides predictions during independent review and counts omissions separately from uncertain cases',async()=>{
 const f=await assuranceFixture();
 try{
  const load:typeof collectMarketSample=async(sector,market)=>{
   const sample={format:'regpilot-market-source-v1',sector,market,checkedAt:'2026-11-26T10:00:00.000Z',start:'2026-11-01',end:'2026-11-26',
    selection:'Fictional publisher selection',source:'https://example.org/',total:18,more:true,
    records:['Software changes','Other consultation','Software research','Licence notice','Unclear subject'].map((title,i)=>({id:String(i),title,url:'https://example.org/'+i,date:'2026-11-26',detail:'notice'}))};
   return {sample,sha256:createHash('sha256').update(JSON.stringify(sample)).digest('hex')};
  };
  const source=(s:Parameters<typeof load>[0],m:Parameters<typeof load>[1])=>load(s,m,'2026-11-26');
  const publish={op:'seal',id:randomUUID(),market:'US',sector:'digital',scope:'A technology services operator serving several business markets.',topics:'software'};
  await changeMarketRouting(f.o,publish,source);
  await changeMarketRouting(f.o,publish,async()=>{throw Error('Retry must use the retained sample');});
  await assert.rejects(()=>changeMarketRouting(f.o,{...publish,scope:'A different selection of operations.'},source),rejects(409));
  const [blind]=(await marketRoutingWorkspace(f.ad)).samples;
  assert.equal(blind.canReview,true);assert.equal(blind.decisions,null);assert.equal(blind.topics,null);assert.equal(blind.score,null);
  assert.equal((await marketRoutingWorkspace(f.out)).samples.length,0);
  const labels=['RELEVANT','RELEVANT','IRRELEVANT','IRRELEVANT','UNCERTAIN'].map((reference,i)=>({id:String(i),reference}));
  const submit={op:'review',id:publish.id,digest:blind.digest,labels,reason:'The independent reviewer checked each publication against these operations.'};
  await assert.rejects(()=>changeMarketRouting(f.out,submit,source),rejects(404));
  await assert.rejects(()=>changeMarketRouting(f.o,submit,source),rejects(403));
  await assert.rejects(()=>changeMarketRouting(f.ad,{...submit,labels:labels.slice(1)},source),rejects(400));
  await assert.rejects(()=>changeMarketRouting(f.ad,{...submit,labels:[labels[0],...labels.slice(0,4)]},source),rejects(400));
  await changeMarketRouting(f.ad,submit,source);
  await changeMarketRouting(f.ad,{...submit,labels:[...labels].reverse()},source);
  await assert.rejects(()=>changeMarketRouting(f.ad,{...submit,reason:'An attempted revision of the final decision.'},source),rejects(409));
  const [reviewed]=(await marketRoutingWorkspace(f.o)).samples;
  assert.deepEqual(reviewed.score,{trueAlerts:1,missed:1,falseAlerts:1,correctExclusions:1,uncertain:1});
  assert.equal(reviewed.sourceDigest,(await source('digital','US')).sha256);assert.equal(reviewed.more,true);
 }finally{await f.cleanup();}
});
