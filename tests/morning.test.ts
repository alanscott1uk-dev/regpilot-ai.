import test from 'node:test';
import assert from 'node:assert/strict';
import {catalogueHealth} from '../lib/horizon/text-check';
import {validateReport} from '../lib/horizon/model';
import {morningReview} from '../lib/horizon/morning';
import {emptyHorizonView} from '../lib/horizon/watchlists';
import {GET,POST} from '../app/api/workspace/desk/morning/route';
import {morningFixture} from './helpers/morning-fixture';

test('published coverage identifies every missing and manual source without projecting metadata onto the text',()=>{
 const r=validateReport(morningFixture(['ico-accountability','sepa-waste-duty','mhra-organisation','vat-records','nrw-waste-duty']));
 const t=catalogueHealth(r);
 assert.equal(t.state,'partial');assert.equal(t.gaps.filter(g=>g.state!=='manual').length,5);
 assert.equal(t.gaps.find(g=>g.id==='ico-accountability')?.state,'denied');
 assert.equal(t.gaps.find(g=>g.id==='sepa-waste-duty')?.url,'https://www.sepa.org.uk/regulation/waste/duty-of-care/');
 assert.equal(t.gaps.find(g=>g.id==='scotland-fire-premises')?.state,'manual');
 assert.equal(catalogueHealth(morningFixture([])).state,'current');
 assert.equal(catalogueHealth(morningFixture([],Date.now()-10801000)).state,'stale');
});
test('legacy, replayed, contradictory, misdated and missing text evidence all stay unknown',()=>{
 const r=morningFixture(),[note,receipt]=r.limitations;
 for(const patch of [{runId:'11'},{codeCommit:'f'.repeat(40)},{limitations:[note]},{limitations:[receipt,receipt,note]},
  {limitations:[note,receipt.slice(0,-1)]},{limitations:['Catalogue text check · forged',receipt]},
  {limitations:[note,receipt.replace(/\|[a-f0-9]{64}\|/,'|'+'e'.repeat(64)+'|')]},
  {collectionMode:'ON_DEMAND_PREVIEW' as const},{generatedAt:new Date(Date.now()+750000).toISOString()}]){
   assert.equal(catalogueHealth({...r,...patch}).state,'unknown');
 }
 assert.equal(catalogueHealth(null).retrieved,null);
});
test('morning priorities show what matched and withhold retained, decided and overdue alerts',()=>{
 const r=morningFixture(),item=r.items[0],p={activities:['medicines'],watchlists:[],decisions:[],limited:false};
 assert.equal(morningReview(r,p).matched,1);
 assert.equal(morningReview(r,{...p,activities:[]}).matched,0);
 const w={name:'Test',id:'demo',archived:false,version:4,filters:emptyHorizonView};
 assert.equal(morningReview(r,{...p,activities:[],watchlists:[w]}).priorities[0].watchlist?.version,4);
 const d={itemId:item.id,revision:item.revision,state:'dismissed',taskId:null};
 assert.equal(morningReview(r,{...p,decisions:[d]}).matched,0);
 assert.equal(morningReview(r,{...p,activities:[],decisions:[{...d,revision:'a'.repeat(32)}]}).matched,1);
 assert.equal(morningReview(r,p,Date.now()+10800001).held,1);
 item.observedAt=r.windowStart;
 assert.equal(morningReview(r,p).priorities.length,0);
});
test('desk API rejects unsigned reads and writes and disables caching',async()=>{
 for(const response of [await GET(new Request('https://example.invalid')),await POST(new Request('https://example.invalid',{method:'POST',body:'{}',headers:{'Content-Type':'application/json'}}))]){
  assert.ok(response.status>=400);assert.equal(response.headers.get('cache-control'),'no-store');
 }
});

import {readFileSync} from 'node:fs';
import {evaluateExtraction} from '../lib/regulatory/extraction-evaluation';
test('exact extraction scoring counts omitted duties, duplicate predictions, missing exceptions and empty responses',()=>{
 const rows=JSON.parse(readFileSync('fixtures/desk-draft-review.json','utf8'));
 const {input,output}=rows[0],proposal=output.obligations[0];
 const {quote,kind,conditions,exceptions,dateQuotes}=proposal;
 const label={quote,kind,conditions,exceptions,dateQuotes};
 const sample={input,output,reference:[label]};
 assert.equal(evaluateExtraction([sample]).shown.hit,1);
 const omitted={...sample,reference:[label,{...label,quote:'This is a fictional exercise'}]};
 assert.equal(evaluateExtraction([omitted]).shown.recall,.5);
 const empty=evaluateExtraction([{...sample,output:{...output,obligations:[]}}]);
 assert.equal(empty.shown.precision,null);assert.equal(empty.shown.miss,1);assert.equal(empty.shown.meetsPointTarget,false);
 const duplicate=evaluateExtraction([{...sample,output:{...output,obligations:[proposal,proposal]}}]);
 assert.equal(duplicate.raw.falsePositive,1);assert.equal(duplicate.shown.falsePositive,0);
 const missedException=evaluateExtraction([{...sample,reference:[{...label,exceptions:['has no legal effect']}]}]);
 assert.equal(missedException.shown.hit,0);assert.equal(missedException.shown.falsePositive,1);
 assert.throws(()=>evaluateExtraction([sample,sample]));
 assert.throws(()=>evaluateExtraction([{...sample,reference:[{...label,quote:'Absent phrase'}]}]));
});

test('the separate scheduled watchdog expects the same source identities and manual coverage',()=>{
 const file=readFileSync('scripts/check-horizon-health.py','utf8');
 const [,stamp,run,commit,digest,codes]=morningFixture([]).limitations[1].split('|');
 assert.ok(stamp&&run&&commit&&file.includes("MANIFEST='"+digest+"'")&&file.includes("MODES='"+codes+"'"));
});
