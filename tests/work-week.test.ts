import test from 'node:test';
import assert from 'node:assert/strict';
import {mondayOf,workWeek,summariseWeek,type WeekEntry} from '../lib/work-week';
import {GET,POST} from '../app/api/workspace/desk/time/route';

const entry:WeekEntry={taskId:'a',status:'approved',title:'Review',category:'Follow-up',start:'2026-03-23T00:00:00Z',
 baselineSeconds:1200,elapsedSeconds:600,baselineEdits:3,edits:1,receipt:'verified'};
test('UK business weeks use Monday midnight and include both clock changes',()=>{
 assert.equal(mondayOf(new Date('2026-03-29T23:00:00Z')),'2026-03-30');
 assert.equal(mondayOf(new Date('2026-03-29T22:59:59Z')),'2026-03-23');
 for(const [d,h] of [['2026-03-23',167],['2026-10-19',169],['2026-12-21',168]] as const){
  const w=workWeek(d);
  assert.equal((w.until.getTime()-w.from.getTime())/3600000,h);
  assert.equal(workWeek(w.next).from.toISOString(),w.until.toISOString());
 }
 for(const invalid of ['2026-02-30','2026-12-25','abc'])assert.throws(()=>workWeek(invalid));
});
test('A slower task counts against the total and corrections cannot cancel across tasks',()=>{
 const slow={...entry,taskId:'b',elapsedSeconds:2000};
 assert.equal(summariseWeek([entry,slow]).netSeconds,-200);
 assert.equal(summariseWeek([entry,slow]).slower,1);
 const mixed=summariseWeek([entry,{...slow,elapsedSeconds:100,edits:4}]);
 assert.equal(mixed.netSeconds,null);assert.equal(mixed.extra,1);assert.equal(mixed.edits,5);
});
test('Pending, rejected, withdrawn and stale comparisons cannot be hidden in a claim',()=>{
 for(const status of ['needsCount','running','paused','review','rejected','withdrawn','stale'] as const){
  const s=summariseWeek([entry,{...entry,status,taskId:'b'}]);
  assert.equal(s.netSeconds,null);assert.equal(s.total,2);assert.equal(s.reviewed,1);
 }
 assert.equal(summariseWeek([]).netSeconds,null);
 assert.throws(()=>summariseWeek([entry,entry]));
 assert.throws(()=>summariseWeek([{...entry,receipt:null}]));
});
test('Timing API checks the private workspace, no-store and request size before work',async()=>{
 const old=process.env.REGPILOT_WORKSPACE_ENABLED;
 try{
  process.env.REGPILOT_WORKSPACE_ENABLED='false';
  const url='https://example.invalid/api/workspace/desk/time';
  const response=await GET(new Request(url));
  assert.equal(response.status,503);assert.equal(response.headers.get('cache-control'),'no-store');
  assert.equal((await POST(new Request(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({large:'a'.repeat(8200)})}))).status,413);
 }finally{if(old===undefined)delete process.env.REGPILOT_WORKSPACE_ENABLED;else process.env.REGPILOT_WORKSPACE_ENABLED=old;}
});
