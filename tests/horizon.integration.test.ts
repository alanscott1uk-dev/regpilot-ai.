import {reviewCapacity} from "../lib/server/review-capacity";
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {db} from '../lib/server/db';
import {changeHorizonWatchlist} from '../lib/server/horizon-watchlists';
import {emptyHorizonView, MAX_WATCHLISTS} from '../lib/horizon/watchlists';
import {assuranceFixture, rejects} from './helpers/assurance-fixture';
import {triageHorizon,horizonWorkspace} from '../lib/server/horizon-service';
import {PUBLISHERS,type HorizonReport} from '../lib/horizon/model';
import type {AuthorizedContext} from '../lib/server/authorization';
test('horizon review is tenant-scoped, assigned, revision-bound, idempotent and cannot turn metadata into a compliance verdict',async()=>{
 const marker=randomUUID(),users=await Promise.all(['a','b','viewer'].map(n=>db.user.create({data:{externalId:n+marker,email:n+marker+'@example.invalid'}}))),orgs=await Promise.all(['a','b'].map(n=>db.organization.create({data:{name:'Fictional horizon '+n+marker}})));
 const old=process.env.REGPILOT_AI_ALLOWED_EMAILS;process.env.REGPILOT_AI_ALLOWED_EMAILS=users.map(u=>u.email).join(',');
 const ctx:AuthorizedContext={organizationId:orgs[0].id,userId:users[0].id,role:'OWNER'},other:AuthorizedContext={organizationId:orgs[1].id,userId:users[1].id,role:'OWNER'};
 const date=new Date().toISOString(),report:HorizonReport={format:'regpilot-horizon-v1',generatedAt:date,windowStart:new Date(Date.now()-30*86400000).toISOString(),codeCommit:null,runId:null,previousAvailable:false,feeds:PUBLISHERS.map(p=>({id:p.id,state:'available',checkedAt:date,total:1,retrieved:1,reason:null})),items:[{id:'a'.repeat(32),revision:'b'.repeat(32),path:'/guidance/fictional-horizon',url:'https://www.gov.uk/guidance/fictional-horizon',title:'Fictional horizon publication',summary:'Fixture only.',documentType:'detailed_guide',kind:'Guidance',publisherIds:['mhra'],updatedAt:date,observedAt:date,firstSeenAt:date,discovery:'BASELINE'}],limitations:[]};
 const input={itemId:report.items[0].id,revision:report.items[0].revision,action:'queue',notes:'Assess this fictional publication for local relevance.',reviewAcknowledged:true,ownerId:users[0].id,dueDate:new Date(Date.now()+7*86400000).toISOString().slice(0,10)};
 try{
  await db.membership.createMany({data:[{organizationId:ctx.organizationId,userId:ctx.userId,role:'OWNER'},{organizationId:other.organizationId,userId:other.userId,role:'OWNER'},{organizationId:ctx.organizationId,userId:users[2].id,role:'VIEWER'}]});
  await assert.rejects(()=>triageHorizon({...ctx,userId:users[2].id,role:'OWNER'},input,async()=>report),(e:any)=>e.status===403);
  await assert.rejects(()=>triageHorizon(ctx,{...input,ownerId:users[1].id},async()=>report),(e:any)=>e.status===409);
  await assert.rejects(()=>triageHorizon(ctx,{...input,revision:'c'.repeat(32)},async()=>report),(e:any)=>e.status===409);
  await assert.rejects(()=>triageHorizon(ctx,input,async()=>({...report,generatedAt:new Date(Date.now()-13*3600000).toISOString(),items:[]})),(e:any)=>!!e);
  const later=new Date(Date.parse(date)+1000).toISOString();
  const retained={...report,generatedAt:later,feeds:report.feeds.map(f=>({...f,checkedAt:later}))};
  for(const action of ['queue','dismiss']){
   await assert.rejects(()=>triageHorizon(ctx,{...input,action},async()=>retained),(e:any)=>e.status===409&&/Retained/.test(e.message));
  }
  assert.equal(await db.obligation.count({where:{organizationId:ctx.organizationId}}),0);
  const watch={action:'save',id:randomUUID(),version:0,name:'Medicines queue',filters:{...emptyHorizonView,publisher:'mhra',phrases:['gmp']}};
  await changeHorizonWatchlist(ctx,watch);
  const triageFrom=(version:number,id=watch.id)=>triageHorizon(ctx,{...input,watchlist:{id,version}},async()=>report);
  await assert.rejects(()=>triageFrom(1),rejects(409));
  const updated=await changeHorizonWatchlist(ctx,{...watch,version:1,filters:{...watch.filters,phrases:['fictional horizon']}});
  await assert.rejects(()=>triageFrom(1),rejects(409));
  await assert.rejects(()=>triageFrom(2,randomUUID()),rejects(409));
  const results=await Promise.all([triageFrom(updated.version),triageFrom(updated.version)]);
  assert.equal(results[0].taskId,results[1].taskId);assert.equal(results.filter(r=>r.reused).length,1);
  const task=await db.obligation.findUniqueOrThrow({where:{id:results[0].taskId!}});assert.equal(task.assigneeId,ctx.userId);assert.equal(task.status,'OPEN');assert.equal(task.sourceCheckedAt,null);assert.match(task.notes,/not a verified legal obligation/);
  assert.match(task.notes,/Medicines queue \(version 2\) · Matched “fictional horizon”/);
  assert.equal((await reviewCapacity(ctx)).open,1);
  assert.equal((await reviewCapacity(other)).open,0);
  await assert.rejects(()=>reviewCapacity({...other,organizationId:ctx.organizationId}),(e:any)=>e.status===403);
  const outstanding=await horizonWorkspace(ctx);
  assert.equal(outstanding.openReviews.length,1);
  assert.equal(outstanding.openReviews[0].id,task.id);
  assert.equal(outstanding.openReviews[0].sourceChecked,false);
  assert.equal(outstanding.openReviews[0].approvedFiles,0);
  assert.equal((await horizonWorkspace(other)).openReviews.length,0);
  await db.obligation.update({where:{id:task.id},data:{status:'COMPLETE'}});
  assert.equal((await horizonWorkspace(ctx)).openReviews.length,0);
  await changeHorizonWatchlist(ctx,{action:'archive',id:watch.id,version:2});
  assert.equal((await triageFrom(2)).reused,true);
  const forensic=await db.auditEvent.findFirstOrThrow({where:{organizationId:ctx.organizationId,action:'horizon.review_queued'}});
  assert.equal((forensic.details as any).snapshot.title,report.items[0].title);
  assert.deepEqual((forensic.details as any).watchlist,{id:watch.id,name:watch.name,version:2,filters:updated.filters,matchedPhrase:'fictional horizon'});
  assert.equal((await horizonWorkspace(other)).decisions.length,0);assert.equal((await horizonWorkspace(ctx)).decisions.length,1);
  await assert.rejects(()=>triageHorizon(ctx,{...input,action:'dismiss'},async()=>report),(e:any)=>e.status===409);
  const revised={...report,items:[{...report.items[0],revision:'c'.repeat(32)}]};
  await triageHorizon(ctx,{...input,revision:'c'.repeat(32),action:'dismiss'},async()=>revised);assert.equal(await db.obligation.count({where:{organizationId:ctx.organizationId}}),1);
  const queued=await triageHorizon(ctx,{...input,revision:'c'.repeat(32)},async()=>revised);assert.equal(queued.reused,false);assert.equal(await db.obligation.count({where:{organizationId:ctx.organizationId}}),2);
  assert.equal(await db.regulatorySnapshot.count({where:{organizationId:ctx.organizationId}}),0,'metadata triage cannot fabricate reviewed source text');
 }finally{
  const ids=orgs.map(o=>o.id);await db.auditEvent.deleteMany({where:{organizationId:{in:ids}}});await db.obligation.deleteMany({where:{organizationId:{in:ids}}});await db.membership.deleteMany({where:{organizationId:{in:ids}}});await db.organization.deleteMany({where:{id:{in:ids}}});await db.user.deleteMany({where:{id:{in:users.map(u=>u.id)}}});if(old===undefined)delete process.env.REGPILOT_AI_ALLOWED_EMAILS;else process.env.REGPILOT_AI_ALLOWED_EMAILS=old;
 }
});

test('shared horizon watchlists enforce tenant membership, versioned edits, replay and the active quota', async () => {
 const priorEmails = process.env.REGPILOT_AI_ALLOWED_EMAILS;
 const x = await assuranceFixture();
 const watch = {action:'save', id:randomUUID(), version:0, name:'Medicines this week',
   filters:{...emptyHorizonView, publisher:'mhra', topic:'medicines', phrases:['GMP'], updatedWithin:'week'}};
 try {
   for (const actor of [x.st,x.ed,{...x.out,organizationId:x.a.id}]) {
     await assert.rejects(()=>changeHorizonWatchlist({...actor,role:'OWNER'},watch),rejects(403));
   }
   const [created,replay] = await Promise.all([changeHorizonWatchlist(x.o,watch),changeHorizonWatchlist(x.o,watch)]);
   assert.deepEqual(created,replay);
   assert.equal(created.version,1);
   assert.deepEqual(created.filters.phrases,['gmp']);
   assert.deepEqual((await horizonWorkspace(x.st)).watchlists,[created]);
   assert.deepEqual((await horizonWorkspace(x.out)).watchlists,[]);
   await assert.rejects(()=>changeHorizonWatchlist(x.out,{...watch,version:1}),rejects(404));
   await changeHorizonWatchlist(x.out,watch);
   await assert.rejects(()=>changeHorizonWatchlist(x.ad,{...watch,id:randomUUID(),name:watch.name.toUpperCase()}),rejects(409));
   const edits=await Promise.allSettled(['Review A','Review B'].map(name=>changeHorizonWatchlist(x.ad,{...watch,version:1,name})));
   assert.equal(edits.filter(r=>r.status==='fulfilled').length,1);
   assert.ok(edits.some(r=>r.status==='rejected' && r.reason.status===409));
   const current=(await horizonWorkspace(x.ed)).watchlists[0];
   assert.equal(current.version,2);
   assert.deepEqual(await changeHorizonWatchlist(x.ad,{...watch,version:1,name:current.name}),current);
   const archive={id:watch.id,action:'archive',version:current.version};
   const archived=await changeHorizonWatchlist(x.o,archive);
   assert.ok(archived.archived);
   assert.deepEqual(await changeHorizonWatchlist(x.o,archive),archived);
   assert.deepEqual((await horizonWorkspace(x.st)).watchlists,[]);
   assert.equal((await horizonWorkspace(x.out)).watchlists[0].version,1);
   assert.equal(await db.auditEvent.count({where:{organizationId:x.a.id,entityType:'HorizonWatchlist',entityId:watch.id}}),3);
   assert.equal(await db.obligation.count({where:{organizationId:x.a.id}}),1);
   await db.horizonWatchlist.createMany({data:Array.from({length:MAX_WATCHLISTS-1},(_,i)=>({
     id:randomUUID(),organizationId:x.a.id,name:'Capacity '+i,filters:emptyHorizonView,changedById:x.o.userId,
   }))});
   const finalSlot=await Promise.allSettled(['Final A','Final B'].map(name=>changeHorizonWatchlist(x.o,{...watch,id:randomUUID(),name})));
   assert.equal(finalSlot.filter(r=>r.status==='fulfilled').length,1);
   assert.ok(finalSlot.some(r=>r.status==='rejected' && r.reason.status===409));
   assert.equal((await horizonWorkspace(x.o)).watchlists.length,MAX_WATCHLISTS);
 } finally {
   try { await x.cleanup(); } finally {
     if(priorEmails===undefined)delete process.env.REGPILOT_AI_ALLOWED_EMAILS;else process.env.REGPILOT_AI_ALLOWED_EMAILS=priorEmails;
   }
 }
});

test('independent site applicability assessment keeps the shortlist blind until every sampled publication is judged',async()=>{
 const {changeApplicabilityAssessment,applicabilityAssessment}=await import('../lib/server/horizon-applicability-assessment');
 const f=await assuranceFixture(),stamp=new Date().toISOString();
 try{
  const seed=(await import('../lib/regulatory/intelligence')).hashValue;
  const items=Array.from({length:24},(_,i)=>{
   const path=i%2===0?'/drug-safety-update/substance-'+i:'/guidance/business-'+i;
   return {id:seed(path),revision:seed([path,1]),path,url:'https://www.gov.uk'+path,title:'Publication '+i,summary:'Official release',documentType:'guidance',kind:'Guidance' as const,
    publisherIds:[i%2===0?'mhra':'hmrc'],updatedAt:stamp,firstSeenAt:stamp,observedAt:stamp,discovery:'BASELINE' as const};
  });
  const report:HorizonReport={format:'regpilot-horizon-v1',generatedAt:stamp,windowStart:new Date(Date.now()-30*86400000).toISOString(),codeCommit:null,runId:null,
   previousAvailable:false,items,limitations:[],feeds:PUBLISHERS.map(p=>({id:p.id,state:'available',checkedAt:stamp,total:20,retrieved:20,reason:null}))};
  const broad={...report,items:report.items.map((item,i)=>i%2===0?{...item,publisherIds:['dsit'],title:'Digital services: provider guidance'}:item)};
  const digital=await changeApplicabilityAssessment(f.o,{action:'START',requestKey:randomUUID(),scope:'Operating a software platform serving companies in the UK.'},async()=>broad);
  assert.equal((await applicabilityAssessment(f.ad,digital.id)).selected?.profile,'uk-digital-services');
  const overseas={...report,items:report.items.map((item,i)=>i%2===0?{...item,publisherIds:['eu-ema'],kind:'Medicine shortage' as const}:item)};
  const cross=await changeApplicabilityAssessment(f.o,{action:'START',profile:'international-medicines',requestKey:randomUUID(),scope:'Manufacturing medicines for European and UK markets.'},async()=>overseas);
  assert.ok((await applicabilityAssessment(f.ad,cross.id)).selected?.rows.some(r=>r.publishers.includes('eu-ema')));
  assert.deepEqual((await applicabilityAssessment(f.ad,undefined,'uk-digital-services')).recent.map(r=>r.id),[digital.id]);
  const start={action:'START',profile:'scottish-pharma-wholesale',requestKey:randomUUID(),scope:'Licensed wholesale supply of human medicines at a Scottish site.'};
  const saved=await changeApplicabilityAssessment(f.o,start,async()=>report);
  assert.deepEqual(await changeApplicabilityAssessment(f.o,start,async()=>{throw Error('An exact retry should reuse its frozen sample');}),saved);
  await assert.rejects(changeApplicabilityAssessment(f.o,{...start,scope:'A different site scope recorded on the same request.'},async()=>report),rejects(409));
  const view=(await applicabilityAssessment(f.ad,saved.id)).selected!;
  assert.equal(view.rows.length,20);assert.equal(view.canReview,true);assert.equal(view.score,null);assert.doesNotMatch(JSON.stringify(view),/suggested|falseAlert|correctAlert/);
  await assert.rejects(applicabilityAssessment(f.out,saved.id),rejects(404));await assert.rejects(applicabilityAssessment(f.ed,saved.id),rejects(403));
  const body={action:'REVIEW',assessmentId:saved.id,sampleHash:view.sampleHash,labels:view.rows.map(r=>({id:r.id,verdict:r.publishers.includes('mhra')?'OUTSIDE_SCOPE':'APPLIES',reason:'The independent reviewer checked the stated site activities.'}))};
  await assert.rejects(changeApplicabilityAssessment(f.o,body),rejects(403));await assert.rejects(changeApplicabilityAssessment(f.ad,{...body,labels:body.labels.slice(1)}),rejects(409));
  await changeApplicabilityAssessment(f.ad,body);
  assert.deepEqual(await changeApplicabilityAssessment(f.ad,{...body,labels:[...body.labels].reverse()}),saved);
  const reviewed=(await applicabilityAssessment(f.o,saved.id)).selected!;
  assert.deepEqual(reviewed.score,{correctAlert:0,falseAlert:10,missed:10,correctExclusion:0,uncertain:0,precision:0,recall:0});
  assert.equal(view.queueEstimate,null);
  assert.equal(reviewed.queueEstimate?.shortlisted,12);assert.equal(reviewed.queueEstimate?.other,12);
  const extended={...report,items:[...items,...Array.from({length:96},(_,n)=>{
   const path='/guidance/tax-extra-'+n;
   return {...items[1],id:seed(path),revision:seed([path,1]),path,url:'https://www.gov.uk'+path};
  })]};
  const weighted=await changeApplicabilityAssessment(f.o,{...start,scope:start.scope+' Extended feed.',requestKey:randomUUID()},async()=>extended);
  const sample=(await applicabilityAssessment(f.ad,weighted.id)).selected!;
  let kept=0,missed=0;
  await changeApplicabilityAssessment(f.ad,{action:'REVIEW',assessmentId:weighted.id,sampleHash:sample.sampleHash,
   labels:sample.rows.map(row=>({id:row.id,verdict:(row.publishers.includes('mhra')?++kept<=8:++missed<=2)?'APPLIES':'OUTSIDE_SCOPE',reason:'Reviewed against the documented operations at this test site.'}))});
  const outcome=(await applicabilityAssessment(f.o,weighted.id)).selected!;
  assert.equal(outcome.score?.recall,0.8);assert.equal(outcome.queueEstimate?.other,108);
  assert.ok(Math.abs(outcome.queueEstimate!.recall!-(12*0.8)/(12*0.8+108*0.2))<1e-9);
  const {assessOfficialIndexes}=await import('../lib/horizon/official-indexes');
  const day=new Date(Date.now()-86400000).toISOString();
  const missing='https://www.gov.uk/drug-safety-update/absent-from-collection';
  const compare=(r:HorizonReport)=>assessOfficialIndexes(r,async u=>{
   if(String(u)!=='https://www.gov.uk/drug-safety-update.atom')return new Response(null,{status:503});
   const entries=[items[0].url,items[2].url,missing].map((url,i)=>'<entry><id>'+url+'</id><title>Publisher notice '+i+'</title><updated>'+day+'</updated><link href="'+url+'"/></entry>');
   return new Response('<feed xmlns="http://www.w3.org/2005/Atom">'+entries.join('')+'</feed>');
  });
  const partial=await compare(report);assert.equal(partial.coverage.available,1);assert.ok(partial.coverage.expected>1);assert.equal(partial.coverage.sampled,3);
  const indexStart={...start,method:'INDEX',requestKey:randomUUID()};
  const fromIndex=await changeApplicabilityAssessment(f.o,indexStart,async()=>report,compare);
  const blind=(await applicabilityAssessment(f.ad,fromIndex.id)).selected!;
  assert.notEqual(saved.id,fromIndex.id);assert.equal(blind.population,3);
  const missingId=blind.rows.find(r=>r.url===missing)!.id;
  const correction={action:'FOLLOW_UP',assessmentId:blind.id,sampleHash:blind.sampleHash,publicationId:missingId,ownerId:f.ed.userId,dueDate:new Date(Date.now()+86400000).toISOString().slice(0,10)};
  await assert.rejects(changeApplicabilityAssessment(f.o,correction),rejects(409));
  assert.ok(blind.rows.some(r=>r.url===missing));assert.doesNotMatch(JSON.stringify(blind),/MISSING|FOUND|suggested|indexDigest|feedRevision/);
  await changeApplicabilityAssessment(f.ad,{action:'REVIEW',assessmentId:blind.id,sampleHash:blind.sampleHash,labels:blind.rows.map(r=>({id:r.id,verdict:r.url===items[2].url?'OUTSIDE_SCOPE':'APPLIES',reason:'The site reviewer compared this official publication to the licence.'}))});
  const classified=(await applicabilityAssessment(f.o,fromIndex.id)).selected!;
  assert.equal(classified.coverage?.missedAtCollection,1);assert.equal(classified.score?.precision,0.5);assert.equal(classified.score?.recall,0.5);
  assert.equal(classified.rows.find(r=>r.url===missing)?.assessment?.collection,'MISSING');
  assert.equal(classified.rows.find(r=>r.url===missing)?.assessment?.feedRevision,null);
  assert.equal(classified.rows.find(r=>r.url===items[2].url)?.assessment?.feedRevision,items[2].revision);
  const {matchesReviewedScope}=await import('../lib/horizon/reviewed-shortlist');
  const filters={...emptyHorizonView,siteView:'scottish-pharma-wholesale' as const};
  const excluded={url:items[2].url,revision:items[2].revision,applies:false,reason:'Outside this site scope',title:items[2].title,missing:false};
  assert.equal(matchesReviewedScope(items[2],filters,stamp,false,excluded),false);
  assert.equal(matchesReviewedScope({...items[2],revision:seed('changed')},filters,stamp,false,excluded),true);
  const applies={...excluded,url:items[1].url,revision:items[1].revision,applies:true};
  assert.equal(matchesReviewedScope(items[1],filters,stamp,false,applies),true);
  assert.equal(matchesReviewedScope(items[1],{...filters,publisher:'mhra'},stamp,false,applies),false);
  await assert.rejects(changeApplicabilityAssessment(f.o,{...correction,ownerId:f.out.userId}),rejects(403));
  const repairs=await Promise.all([changeApplicabilityAssessment(f.o,correction),changeApplicabilityAssessment(f.ad,correction)]);
  assert.equal(repairs[0].taskId,repairs[1].taskId);
  const fixed=(await applicabilityAssessment(f.o,blind.id)).selected!.rows.find(r=>r.id===missingId)!;
  assert.equal(fixed.followUp?.reason,'Investigate missed publication');assert.equal(fixed.followUp?.task?.id,repairs[0].taskId);
  const follow=await db.obligation.findUniqueOrThrow({where:{id:repairs[0].taskId}});assert.equal(follow.sourceUrl,missing);assert.equal(follow.assigneeId,f.ed.userId);
  await assert.rejects(changeApplicabilityAssessment(f.out,correction),rejects(404));
  await assert.rejects(changeApplicabilityAssessment(f.o,{...indexStart,method:'QUEUE'},async()=>report),rejects(409));
  await assert.rejects(changeApplicabilityAssessment(f.o,{...indexStart,profile:'scottish-medicines-only'},async()=>report,compare),rejects(409));
  const medicinesStart={...indexStart,requestKey:randomUUID(),profile:'scottish-medicines-only'};
  const medicinesStudy=await changeApplicabilityAssessment(f.o,medicinesStart,async()=>report,compare);
  assert.notEqual(medicinesStudy.id,fromIndex.id);
  assert.equal((await applicabilityAssessment(f.ad,medicinesStudy.id)).selected?.profile,'scottish-medicines-only');
  assert.equal((await changeApplicabilityAssessment(f.o,{...medicinesStart,requestKey:randomUUID()},async()=>report,compare)).id,medicinesStudy.id);
  assert.equal(reviewed.reviewerId,f.ad.userId);await assert.rejects(changeApplicabilityAssessment(f.ad,{...body,labels:body.labels.map(r=>({...r,verdict:'UNCERTAIN'}))}),rejects(409));
 }finally{await f.cleanup();}
});
