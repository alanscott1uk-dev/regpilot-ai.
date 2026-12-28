import test from 'node:test';
import assert from 'node:assert/strict';
import {GET,POST} from '../app/api/workspace/work/route';
const id='123e4567-e89b-42d3-a456-426614174000';
const post=(body:unknown,headers={'content-type':'application/json'})=>new Request('https://example.invalid/api/workspace/work',{method:'POST',headers,body:JSON.stringify(body)});
test('work hub is gated, non-cacheable and requires verified identity before database access',async()=>{
 process.env.REGPILOT_WORKSPACE_ENABLED='false';
 for(const response of [await GET(new Request('https://example.invalid?organizationId='+id)),await POST(post({organizationId:id,operation:'preview'}))]){assert.equal(response.status,503);assert.equal(response.headers.get('cache-control'),'no-store');}
 Object.assign(process.env,{REGPILOT_WORKSPACE_ENABLED:'true',DATABASE_URL:'postgresql://unused:unused@127.0.0.1:1/unused',SUPABASE_URL:'https://example.invalid',SUPABASE_PUBLISHABLE_KEY:'fixture',REGPILOT_AI_ALLOWED_EMAILS:'fixture@example.invalid'});
 assert.equal((await GET(new Request('https://example.invalid?organizationId=bad'))).status,400);
 assert.equal((await GET(new Request('https://example.invalid?organizationId='+id))).status,401);
 assert.equal((await GET(new Request('https://example.invalid?organizationId='+id+'&taskId='+id))).status,401);
 for(const operation of ['preview','apply','start','create','outlook'])assert.equal((await POST(post({organizationId:id,operation}))).status,401);
 assert.equal((await POST(post({organizationId:id,operation:'complete'}))).status,400);
 assert.equal((await POST(post({organizationId:id},{'content-type':'text/plain'}))).status,415);
 assert.equal((await POST(post({organizationId:id,operation:'preview',data:'£'.repeat(9000)}))).status,413);
 assert.equal((await POST(post(null))).status,400);
 const invalid=new Request('https://example.invalid',{method:'POST',headers:{'content-type':'application/json'},body:'{broken'});
 assert.equal((await POST(invalid)).status,400);
});

import {calendarDays,deskQuery,flagList,shiftMonth} from '../lib/work-desk';
import {signInDestination} from '../lib/auth-flow.mjs';
test('desk calendar respects leap years, UTC month edges and bounded flags',()=>{
 assert.equal(calendarDays('2028-02').at(-1),'2028-02-29');
 assert.equal(calendarDays('2026-12')[1],'2026-12-01');
 assert.equal(shiftMonth('2026-12',1),'2027-01');
 assert.equal(shiftMonth('2000-01',-1),'2000-01');
 assert.equal(signInDestination('/team/desk'),'/team/desk');
 for(const query of ['month=2026-00','month=2026-11&day=2026-12-01','month=2026-02&day=2026-02-29','month=2026-12&flags=oops','month=2026-12&flags='+Array(101).fill(id).join(',')]){
  assert.throws(()=>deskQuery(new URLSearchParams(query)));
 }
 assert.deepEqual(flagList(JSON.stringify([id,id])),[id]);assert.deepEqual(flagList('bad'),[]);
 assert.deepEqual(deskQuery(new URLSearchParams('month=2026-12&flags=')).ids,[]);
});

import {researchLinks} from '../lib/work-desk';
test('desk validates review folders and prevents mixed scopes',()=>{
 for(const queue of ['gaps','horizon'])assert.equal(deskQuery(new URLSearchParams({month:'2026-12',queue})).queue,queue);
 for(const values of ['queue=unknown','queue=gaps&flags=','queue=horizon&files=1','queue=horizon&view=complete','queue=gaps&day=2026-12-01']){
  assert.throws(()=>deskQuery(new URLSearchParams('month=2026-12&'+values)));
 }
});
test('desk recognises public reference formats once and never includes notes in destinations',()=>{
 assert.deepEqual(researchLinks('Private draft. NCT00004451, PMID: 22966082. PMCID: PMC3257301. pmc3257301 / pmid 22966082?secret=hidden'),[
   {label:'ClinicalTrials.gov · NCT00004451',href:'https://clinicaltrials.gov/study/NCT00004451'},
   {label:'PubMed · 22966082',href:'https://pubmed.ncbi.nlm.nih.gov/22966082/'},
   {label:'PubMed Central · PMC3257301',href:'https://pmc.ncbi.nlm.nih.gov/articles/PMC3257301/'}
 ]);
});
test('desk ignores malformed identifiers, unlabelled numbers and user-supplied domains',()=>{
 for(const note of ['','12245678','PMC0','PMID 03','PMID: 12345678901','testNCT00004451','NCT000044511','NCT00000000','PMC123x','https://example.invalid/unsupported']){
  assert.deepEqual(researchLinks(note),[]);
 }
 assert.deepEqual(researchLinks('https://example.invalid/PMC1234?org=555'),[{label:'PubMed Central · PMC1234',href:'https://pmc.ncbi.nlm.nih.gov/articles/PMC1234/'}]);
});
