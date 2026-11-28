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
