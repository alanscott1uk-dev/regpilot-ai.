// Run with node --import tsx scripts/benchmark-horizon-briefing.mjs
// In-memory count-limit stress case. The 4 MB wire limit can reduce real feed size.
import assert from 'node:assert/strict';
import * as briefing from '../lib/horizon/briefing.ts';
import * as watches from '../lib/horizon/watchlists.ts';
import * as model from '../lib/horizon/model.ts';
const {reviewContext,reviewBoard}=briefing.default||briefing;
const {emptyHorizonView,MAX_WATCHLISTS}=watches.default||watches;
const {MAX_RETAINED_ITEMS}=model.default||model;
const snapshot='2026-12-22T12:00:00.000Z';
const lists=Array.from({length:MAX_WATCHLISTS},(_,i)=>({
 id:String(i),name:'Topic '+i,archived:false,version:1,
 filters:{...emptyHorizonView,phrases:['topic '+i,'key '+i,'sector '+i,'term '+i,'area '+i,'word '+i,'issue '+i,'industry '+i]}
}));
const records=Array.from({length:MAX_RETAINED_ITEMS},(_,i)=>({
 id:i.toString(16).padStart(32,'0'),revision:'1'.repeat(32),title:'Fictional record '+i,
 summary:'Information about a proposed change for industry '+(i%MAX_WATCHLISTS)+'. Review the scope before acting.',
 kind:'Guidance',publisherIds:['mhra'],discovery:'FIRST_SEEN',observedAt:snapshot,updatedAt:snapshot
}));
const decisions=records.slice(0,500).map(item=>({itemId:item.id,revision:item.revision,state:'dismissed',taskId:null}));
const times=[],switches=[];
for(let iteration=0;iteration<6;iteration++){
 const start=performance.now(),signalsFor=reviewContext(decisions,lists);
 const rows=records.map(item=>({item,signals:signalsFor(item,snapshot),issue:null}));
 const queue=reviewBoard(rows,'priority',true);
 const done=performance.now();
 assert.equal(queue.counts.all,records.length);
 assert.equal(queue.items.length,records.length-decisions.length);
 for(const [i,row] of rows.entries()){
  assert.equal(row.signals.matches.length,1);
  assert.equal(row.signals.matches[0].id,String(i%lists.length));
 }
 const second=performance.now();
 assert.equal(reviewBoard(rows,'all',true).items.length,records.length);
 if(iteration){times.push(done-start);switches.push(performance.now()-second);}
}
const median=values=>+values.sort((a,b)=>a-b)[2].toFixed(2);
console.log({records:records.length,lists:lists.length,decisions:decisions.length,medianBuildMs:median(times),medianSwitchMs:median(switches)});
