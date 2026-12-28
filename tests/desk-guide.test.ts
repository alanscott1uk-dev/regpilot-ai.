import assert from 'node:assert/strict';
import test from 'node:test';
import {dayItems,dueLabel,findActions,guideStep,shiftDay,type DayItem} from '../lib/desk-guide';
import {taskWorkflow,type WorkProgress} from '../lib/work-hub.mjs';

const row=(id:string,options:Partial<WorkProgress>={}):DayItem=>({
 id,title:'Example '+id,assigneeId:'member',dueDate:'2026-12-31',status:'OPEN',
 workflow:taskWorkflow({id,status:'OPEN'},'org',{role:'OWNER',pendingFiles:false,reviewableFiles:false,sourceLinked:false,evidenceCount:0,...options})
});

test('My day puts a step I can take first and keeps earlier handoffs visible',()=>{
 const waiting=row('waiting',{pendingFiles:true,reviewableFiles:false});
 const next=row('next'),later=row('later');
 const rows=[waiting,next,later,row('fourth')];
 assert.deepEqual(dayItems(rows,'member'),[next,waiting,later]);
 assert.equal(rows[0],waiting);
 assert.deepEqual(dayItems([waiting],'member'),[waiting]);
 assert.deepEqual(dayItems([],'member'),[]);
});
test('personal guidance ignores closed, unassigned and other people’s work',()=>{
 const t=row('foreign');
 assert.deepEqual(dayItems([{...t,status:'COMPLETE'},{...t,assigneeId:null},t],'someone-else'),[]);
 assert.deepEqual(dayItems([{...t,status:'COMPLETE'}],'member'),[]);
});
test('viewers and ineligible reviewers are never directed to upload or approve',()=>{
 const review=row('file',{pendingFiles:true,reviewableFiles:true});
 assert.equal(guideStep(review.workflow,true).target,'task-files');
 assert.equal(guideStep(review.workflow,false).target,undefined);
 for(const role of ['ADMIN','EDITOR','OWNER']){
  const blocked=row(role,{role,pendingFiles:true,reviewableFiles:false});
  const guide=guideStep(blocked.workflow,true);
  assert.equal(guide.target,undefined);assert.match(guide.hint,/different administrator/);
 }
});
test('steps follow the server workflow and retain specialist and source decisions',()=>{
 assert.equal(guideStep(row('file').workflow,true).target,'task-upload');
 assert.equal(guideStep(row('source',{sourceMissing:true}).workflow,true).target,undefined);
 const specialist=taskWorkflow({id:'item',status:'OPEN',auditRequest:{}},'org',{role:'OWNER',pendingFiles:false,reviewableFiles:false,sourceLinked:false,evidenceCount:1});
 assert.equal(guideStep(specialist,true).target,undefined);
 const complete=row('finish',{evidenceCount:1,completion:{checked:true,ready:true,blockers:[]}});
 assert.equal(guideStep(complete.workflow,true).target,'task-completion');
 assert.equal(guideStep(complete.workflow,false).target,undefined);
});
test('quick dates preserve the workspace UTC calendar through leap days and year boundaries',()=>{
 const today='2026-12-31';
 assert.equal(dueLabel(today+'T00:00:00Z',today),'Due today');
 assert.equal(dueLabel('2027-01-01',today),'Due tomorrow');
 assert.match(dueLabel('2026-12-30',today),/^Overdue/);
 assert.equal(shiftDay(today,7),'2027-01-07');
 assert.equal(shiftDay('2028-02-28',1),'2028-02-29');
});
test('ordinary questions find a focused view or draft and respect editing rights',()=>{
 assert.equal(findActions('Where are my tasks?',true)[0].key,'mine');
 assert.equal(findActions('How do I upload proof?',true)[0].key,'upload');
 assert.equal(findActions('Make a task from an email',true)[0].key,'office');
 assert.equal(findActions('What needs checking?',true)[0].key,'review');
 assert.equal(findActions('Where am I behind?',false)[0].key,'overdue');
 assert.equal(findActions('find a file',false)[0].key,'files');
 assert.deepEqual(findActions('create a task',false),[]);
 assert.deepEqual(findActions('upload a file',false),[]);
 assert.deepEqual(findActions('where can I',true),[]);
 assert.deepEqual(findActions('Delete every file',true),[]);
});
