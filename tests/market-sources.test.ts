import test from 'node:test';
import assert from 'node:assert/strict';
import {federalRegisterSample,marketSectors} from '../lib/horizon/market-sources';
import {getProfile} from '../lib/audit-catalogue/catalogue';
import {businessViewReason} from '../lib/horizon/watchlists';
import type {HorizonItem} from '../lib/horizon/model';

test('every market sector links to published UK and EU provisions',()=>{
 for(const {references} of Object.values(marketSectors)){
  const profiles=references.map(getProfile);
  assert.ok(profiles.every(p=>p&&p.count>0));
  assert.deepEqual(new Set(profiles.map(p=>p!.source)),new Set(['eu','uk']));
 }
});
test('market samples verify agency, identity, date, result totals and origin',async()=>{
 const agency=marketSectors.retail.agency;
 const row={document_number:'2026-12345',publication_date:'2026-11-27',title:'Product safety notice',html_url:'https://www.federalregister.gov/documents/2026/11/27/2026-12345/product-safety',type:'Notice',agencies:[{slug:agency}]};
 const read=(rows:unknown[],count=rows.length)=>federalRegisterSample('retail','2026-11-28',async(input)=>{
  const url=new URL(String(input));assert.equal(url.searchParams.get('conditions[agencies][]'),agency);
  assert.equal(url.searchParams.get('conditions[publication_date][gte]'),'2026-10-30');return Response.json({count,results:rows});
 });
 assert.equal((await read([row])).rows[0].url,row.html_url);assert.equal((await read([])).count,0);
 for(const bad of [{...row,agencies:[]},{...row,html_url:'https://example.org/'},{...row,document_number:'2026-99999'},{...row,publication_date:'2025-11-27'}])await assert.rejects(read([bad]));
 await assert.rejects(read([row,row]));await assert.rejects(read([],5));
});
test('business shortlists distinguish activities, publishers and jurisdictions',()=>{
 const item=(title:string,publisher:string,kind='Guidance',path='/guidance/example')=>({title,publisherIds:[publisher],kind,path,summary:''} as HorizonItem);
 assert.ok(businessViewReason(item('Digital markets regulation','cma'),'uk-digital-services'));
 assert.equal(businessViewReason(item('Digital markets regulation','cma'),'uk-employment'),null);
 assert.ok(businessViewReason(item('Industrial emissions','environment-agency'),'uk-manufacturing'));
 assert.ok(businessViewReason(item('Consumer protection','cma'),'uk-retail'));
 assert.ok(businessViewReason(item('New guidance on payroll','hmrc'),'uk-employment'));
 assert.ok(businessViewReason(item('Corporation tax','hmrc'),'uk-business-tax'));
 assert.ok(businessViewReason(item('Medicine shortage','eu-ema','Medicine shortage'),'international-medicines'));
 assert.ok(businessViewReason(item('Enforcement notice','us-fda','Safety alert','/us-fda/drug-events/123'),'international-medicines'));
});

import {euMarketSample,ukMarketSample} from '../lib/horizon/market-publications';
import {collectMarketSample} from '../lib/server/market-source-sample';
import {createHash} from 'node:crypto';

test('EU source receipts bind document identity, date and cited instruments to the sector',async()=>{
 const day='2026-11-28',lit=(value:string)=>({type:'literal',value});
 const row={celex:lit('52026XC06005'),date:{...lit('2026-11-12'),datatype:'http://www.w3.org/2001/XMLSchema#date'},label:lit('Example Commission notice'),cited:lit('32022R2065 32023R2854')};
 const read=(bindings:unknown[],headers:Record<string,string>={})=>euMarketSample('digital',day,async input=>{
  const url=new URL(String(input)),query=url.searchParams.get('query')!;
  assert.equal(url.origin,'https://publications.europa.eu');assert.match(query,/work_cites_work/);
  assert.match(query,/"32022R2065"\^\^xsd:string/);assert.match(query,/2026-08-31/);
  return Response.json({head:{vars:['celex','date','label','cited']},results:{bindings}},{headers});
 });
 assert.equal((await read([row])).rows[0].cited,'Digital Services Act · EU Data Act');
 assert.equal((await read([])).more,false);
 for(const invalid of [{...row,cited:lit('32000R0001')},{...row,date:{...row.date,value:'2026-01-01'}},{...row,celex:lit('https://untrusted.example/')},{...row,label:lit(' ')}])await assert.rejects(read([invalid]));
 await assert.rejects(read([row,row]));await assert.rejects(read([],{'x-sql-state':'S1TAT'}));
 const bounded=await read(Array.from({length:11},(_,i)=>({...row,celex:lit('52026XC060'+String(i).padStart(2,'0'))})));
 assert.equal(bounded.rows.length,10);assert.equal(bounded.more,true);
});
test('UK samples bind results to the publisher and window and export the verified source',async()=>{
 const row={title:'Test financial publication',link:'/government/publications/example',public_timestamp:'2026-11-27T12:00:00Z',organisations:[{slug:'hm-treasury'}]};
 const fetcher=(rows:unknown[],total=rows.length):typeof fetch=>async input=>{
  const u=new URL(String(input));assert.equal(u.origin,'https://www.gov.uk');assert.equal(u.searchParams.get('filter_organisations'),'hm-treasury');
  return Response.json({total,results:rows});
 };
 const {sample,sha256}=await collectMarketSample('finance','UK','2026-11-28',fetcher([row]));
 assert.equal(sample.records[0].url,'https://www.gov.uk'+row.link);assert.equal(sample.total,1);
 assert.equal(sha256,createHash('sha256').update(JSON.stringify(sample)).digest('hex'));
 for(const bad of [{...row,organisations:[]},{...row,public_timestamp:'2026-12-15T00:00:00Z'},{...row,link:'//external.invalid/path'}])
  await assert.rejects(ukMarketSample('finance','2026-11-28',fetcher([bad])));
 await assert.rejects(ukMarketSample('finance','2026-11-28',fetcher([row,row])));
 await assert.rejects(ukMarketSample('finance','2026-11-28',fetcher([],4)));
});

import {compareMarketReceipts} from '../lib/horizon/market-changes';

test('compares scoped dated samples and rejects damaged, newer, ambiguous or differently selected readings',async()=>{
 const doc=(id:string)=>({id,title:'Document '+id,url:'https://example.org/'+id,date:'2026-11-26',detail:'Notice'});
 const prior={format:'regpilot-market-source-v1',market:'UK',sector:'digital',checkedAt:'2026-11-26T08:00:00Z',
  start:'2026-10-28',end:'2026-11-26',source:'https://www.gov.uk/',selection:'GOV.UK publications',total:8,more:true,records:['a','b','c'].map(doc)};
 const pack=(sample:typeof prior)=>JSON.stringify({sample,sha256:createHash('sha256').update(JSON.stringify(sample)).digest('hex')});
 const current={...prior,market:'UK' as const,checkedAt:'2026-11-27T08:00:00Z',records:[doc('d'),{...doc('b'),date:'2026-11-27'},doc('c')]};
 const delta=await compareMarketReceipts(pack(prior),current);
 assert.deepEqual(delta.added.map(r=>r.id),['d']);assert.deepEqual(delta.left.map(r=>r.id),['a']);
 assert.deepEqual(delta.changed.map(r=>[r.row.id,r.fields]),[['b',['date']]]);assert.equal(delta.unchanged,1);
 assert.equal((await compareMarketReceipts(pack({...prior,records:[]}),current)).added.length,3);
 await assert.rejects(()=>compareMarketReceipts(pack(prior).replace('Document a','Altered'),current),/digest/);
 for(const change of [{market:'EU'},{sector:'manufacturing'},{checkedAt:'2026-11-28T08:00:00Z'},{records:[doc('a'),doc('a')]}])
  await assert.rejects(()=>compareMarketReceipts(pack({...prior,...change}),current));
});
