import assert from 'node:assert/strict';
import test from 'node:test';
import {officeItems,chatDraft,taskCalendar,validOfficeLink,graphRead,type MicrosoftSetup} from '../lib/desk-microsoft';
import {pairedReview,type DeskTrial} from '../lib/desk-trials';
import {compareDocuments} from '../lib/regulatory/cross-check';
import {GET as setup} from '../app/api/workspace/desk/route';
import {officeRegistration} from '../lib/server/desk-config';
import {randomUUID} from 'node:crypto';

const office:MicrosoftSetup={client:randomUUID(),tenant:randomUUID(),drive:'example',host:'fictional.sharepoint.com'};
test('Graph reads use fixed endpoints and metadata only, with calendar window and explicit library',()=>{
 const date=new Date('2027-02-26T01:00:00Z');
 const mail=graphRead('mail',office),events=graphRead('events',office,date),files=graphRead('files',office);
 assert.ok(mail.scope.endsWith('/Mail.ReadBasic'));
 assert.ok(events.scope.endsWith('/Calendars.ReadBasic'));
 assert.equal(new URL(events.url).searchParams.get('endDateTime'),'2027-03-12T01:00:00.000Z');
 assert.equal(new URL(files.url).pathname,'/v1.0/drives/example/root/children');
 assert.throws(()=>graphRead('files',{...office,drive:undefined}));
 for(const r of [mail,events,files]){
  assert.equal(new URL(r.url).origin,'https://graph.microsoft.com');
  assert.doesNotMatch(r.url,/body|attachments|attendees/i);
 }
});
test('Graph metadata deduplicates and excludes bodies, IDs, malformed URLs and file tokens',async()=>{
 const msg={id:'MS-PRIVATE-ID',subject:'Review supplier',body:'PRIVATE-BODY',webLink:'https://example.invalid/x'};
 const items=await officeItems('mail',office,{value:[msg,msg]});
 assert.equal(items.length,1);assert.match(items[0].key,/^[0-9a-f]{64}$/);
 assert.doesNotMatch(JSON.stringify(items),/MS-PRIVATE-ID|PRIVATE-BODY|invalid/);
 const b=await officeItems('mail',{...office,tenant:randomUUID()},{value:[msg]});
 assert.notEqual(items[0].key,b[0].key);
 assert.equal(validOfficeLink('files','https://fictional.sharepoint.com/evidence/a.pdf',office.host),true);
 for(const url of ['https://fictional.sharepoint.com.evil.invalid','https://x@fictional.sharepoint.com','https://fictional.sharepoint.com/a?token=hidden','https://fictional.sharepoint.com/:x:/test'])assert.equal(validOfficeLink('files',url,office.host),false);
 await assert.rejects(officeItems('files',office,{}));
});
test('workspace config rejects unauthorised and secret-bearing records',async()=>{
 const old=process.env.REGPILOT_DESK_MICROSOFT;
 try{
  process.env.REGPILOT_DESK_MICROSOFT=JSON.stringify({a:office,b:{...office,secret:'hidden'}});
  assert.deepEqual(officeRegistration('a'),office);
  assert.equal(officeRegistration('b'),null);assert.equal(officeRegistration('c'),null);
  const response=await setup(new Request('https://example.invalid?organizationId='+randomUUID()));
  assert.ok([401,403,503].includes(response.status));assert.equal(response.headers.get('cache-control'),'no-store');
 }finally{if(old===undefined)delete process.env.REGPILOT_DESK_MICROSOFT;else process.env.REGPILOT_DESK_MICROSOFT=old;}
});
test('calendar folding, leap-day rollover, line injection and single-recipient Teams drafts',()=>{
 const url='https://example.invalid/team/work?taskId=a&organizationId=b';
 const ics=taskCalendar({id:'test',title:'中文'.repeat(70)+'\r\nATTENDEE:test',dueDate:'2028-02-29',updatedAt:'2026-11-21'},url);
 assert.match(ics,/DTEND;VALUE=DATE:20280301/);assert.doesNotMatch(ics,/\nATTENDEE/);
 assert.ok(ics.split('\r\n').every(line=>Buffer.byteLength(line)<=75));
 assert.equal(chatDraft('a@b.uk,c@d.uk',url),null);
 assert.equal(chatDraft('a@b.uk;c@d.uk',url,'recheck'),null);
 const recheck=new URL(chatDraft('admin@example.invalid',url,'recheck')!);
 assert.equal(recheck.searchParams.get('users'),'admin@example.invalid');
 assert.equal(recheck.searchParams.get('message'),'Please review the connection and request a fresh check in RegPilot. Workspace access is required. '+url);
 const draft=new URL(chatDraft('alex+review@example.invalid',url)!);
 assert.equal(draft.host,'teams.microsoft.com');assert.ok(draft.searchParams.get('message')!.includes(url));
});
const trial:DeskTrial={id:'a',participantId:'a',release:'test',track:'intake',plannedComparator:'S001',externalMarket:'UK',startedAt:'2026-01-01',elapsedSeconds:60,
 current:true,accepted:true,environment:'PROTECTED_PILOT',steps:['intake'],results:[{step:'intake',outcome:'PASS',assisted:false,unsupported:0,edits:1}],
 comparison:{productId:'S001',sameTasks:true,evidenceId:'e',elapsedSeconds:80,edits:2,method:'Test'}};
test('paired review keeps first failures, excludes synthetic and cross-release data and withholds incomplete cohorts',()=>{
 const failed={...trial,results:[{...trial.results[0],outcome:'FAIL'}]};
 const view=pairedReview([failed,{...trial,id:'b',startedAt:'2026-01-02'},{...trial,release:'x'},{...trial,environment:'FIXTURE'}],'test',false);
 assert.equal(view.groups[0].clean,0);assert.equal(view.groups[0].repeat,1);assert.equal(view.groups[0].secondsSaved,null);assert.equal(view.excluded,2);
 assert.equal(pairedReview([trial],'test',true).groups.length,0);
 for(const sample of [{...trial,current:false},{...trial,accepted:false},{...trial,plannedComparator:'S004'}])assert.equal(pairedReview([sample],'test',false).groups[0].pending,1);
});
test('mixed comparison methods cannot support a pooled median',()=>{
 const other={...trial,participantId:'c',comparison:{...trial.comparison!,method:'Other method'}};
 const g=pairedReview([trial,{...trial,participantId:'b'},other],'test',false).groups[0];
 assert.equal(g.clean,3);assert.equal(g.secondsSaved,null);assert.equal(g.editsSaved,null);
});
test('matched medians preserve losses and separate time from corrections',()=>{
 const r=pairedReview([trial,{...trial,participantId:'b',elapsedSeconds:90},{...trial,participantId:'c',elapsedSeconds:180}],'test',false).groups[0];
 assert.equal(r.secondsSaved,-10);assert.equal(r.editsSaved,1);assert.equal(r.jointWins,1);
});
test('cross-publication comparison uses exact offsets, preserves caveats and abstains when unrelated',()=>{
 const q='Operators must keep supplier review records for 5 years.';
 const text='Background.\r\nOperators must not keep supplier review records for 3 years unless requested.';
 const match=compareDocuments(q,text)!.passages[0];
 assert.equal(match.quote,text.slice(match.start,match.end));
 assert.deepEqual(match.reasons,['Different instruction','Different figures or periods','Check conditions']);
 assert.equal(compareDocuments(q,'Managers must update staff training before Friday.'),null);
 assert.equal(compareDocuments(q,q+' '+q)?.ambiguous,true);
});

import {observedFreshness} from '../lib/horizon/briefing';
test('freshness counts only observed hours and includes the ongoing outage',()=>{
 const h=3600000;
 assert.deepEqual(observedFreshness([h,5*h,5*h,8*h,17*h],13*h),{hours:12,overdueHours:3,snapshots:2,fullWeek:false});
 assert.equal(observedFreshness([0,200*h],200*h)!.overdueHours,168);
 assert.equal(observedFreshness([5*h],5*h),null);
});

import {readFileSync} from 'node:fs';
import {draftReview} from '../lib/regulatory/draft-review';
test('draft evaluation separates false acceptances and false rejections without counting invalid data',()=>{
 const cases=JSON.parse(readFileSync('fixtures/desk-draft-review.json','utf8'));
 assert.deepEqual(draftReview(cases),{cases:12,retained:5,withheld:7,falseAcceptances:[],falseRejections:[]});
 assert.deepEqual(draftReview([{...cases[0],expected:'withhold'}]).falseAcceptances,[1]);
 assert.deepEqual(draftReview([{...cases[8],expected:'retain'}]).falseRejections,[1]);
 assert.throws(()=>draftReview([{...cases[0],output:{obligations:[],limitations:[]}}]));
});

test('paired time target counts people and rejects faster outcomes with additional corrections',()=>{
 const first={...trial,elapsedSeconds:40},second={...trial,participantId:'b',elapsedSeconds:30,results:[{...trial.results[0],edits:3}]};
 const third={...trial,participantId:'c',elapsedSeconds:100};
 const run=(thirdSample:DeskTrial)=>pairedReview([first,second,thirdSample],'test',false).groups[0];
 assert.equal(run(third).speedRatio,2);assert.equal(run(third).halfTime,1);
 assert.equal(run({...third,elapsedSeconds:0}).speedRatio,null);
 assert.equal(run({...third,accepted:false}).halfTime,null);
});

import {parseOutlookTasks} from '../lib/server/outlook-tasks';
test('Only active flags become suggestions, with the same identity as inbox imports',async()=>{
 const flagged=graphRead('flagged',office),url=new URL(flagged.url);
 assert.equal(url.pathname,'/v1.0/me/mailFolders/inbox/messages');
 assert.equal(url.searchParams.get('$filter'),"flag/flagStatus eq 'flagged'");
 assert.equal(url.searchParams.get('$select'),'id,subject,receivedDateTime,webLink,flag');
 assert.equal(url.searchParams.has('$orderby'),false);
 assert.equal(flagged.scope,graphRead('mail',office).scope);
 const source={id:'PRIVATE-MESSAGE',subject:'Check packaging',flag:{flagStatus:'flagged',dueDateTime:{dateTime:'2028-02-29T00:00:00.0000000',timeZone:'GMT Standard Time'}},body:'PRIVATE-BODY'};
 const [same]=await officeItems('mail',office,{value:[source]});
 const rows=await officeItems('flagged',office,{value:[
  source,source,{id:'no-flag'},null,{id:'finished',flag:{flagStatus:'complete'}},
  {id:'cleared',flag:{flagStatus:'notFlagged'}},
  {...source,id:'bad',flag:{flagStatus:'flagged',dueDateTime:{dateTime:'2027-02-29T00:00:00'}}}
 ]});
 assert.equal(rows.length,2);assert.equal(rows[0].key,same.key);
 assert.equal(rows[0].flagDate,'2028-02-29');assert.equal(rows[1].flagDate,undefined);
 assert.doesNotMatch(JSON.stringify(rows),/PRIVATE-/);
 assert.equal((await officeItems('flagged',office,{value:Array.from({length:35},(_,i)=>({...source,id:String(i)}))})).length,25);
});

test('Outlook task requests allow reviewed fields only, unique private keys and real dates',()=>{
 const row={officeKey:'a'.repeat(64),title:'  Review statement  ',dueDate:'2027-03-22'};
 const request={items:[row],assigneeId:randomUUID()};
 assert.equal(parseOutlookTasks(request)[0].task.title,'Review statement');
 for(const bad of [{...request,refresh_token:'x'},{...request,items:[]},{...request,items:[row,row]},
  {...request,items:Array.from({length:26},(_,i)=>({...row,officeKey:i.toString(16).padStart(64,'0')}))},
  ...[{dueDate:'2027-02-29'},{officeKey:'raw'},{body:'mail'},{url:'private'},{title:' '},{title:'a\u202eb'}].map(p=>({...request,items:[{...row,...p}]}))
 ])assert.throws(()=>parseOutlookTasks(bad));
});
