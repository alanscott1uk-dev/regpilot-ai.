import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {parseWorkCreate,WorkInputError} from '../work-hub.mjs';
import {hashValue} from '../regulatory/intelligence';
import type {AuthorizedContext} from './authorization';
import {officeRegistration} from './desk-config';
import {transaction} from './workspace-transaction';
import {requireMember,WRITER} from './workspace-member';
import {IntelligenceError} from './workspace-error';

// Same identity as the one-at-a-time picker, including across inbox and flags.
export function officeTaskKey(office:unknown,org:string){
 if(typeof office!=='string'||!/^[a-f0-9]{64}$/.test(office))throw new IntelligenceError('Invalid source fingerprint.');
 return 'ms:'+hashValue({office,org}).slice(0,60);
}

// Reject unexpected fields. Message identifiers, links, tokens and bodies have
// no place in the import payload. A fingerprint is for deduplication only.
const schema=z.object({
 assigneeId:z.uuid(),
 items:z.array(z.object({
  officeKey:z.string().regex(/^[a-f0-9]{64}$/),
  title:z.string().trim().min(1).max(160).regex(/^[^\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+$/),
  dueDate:z.string()
 }).strict()).min(1).max(25)
}).strict();

export function parseOutlookTasks(input:unknown){
 const parsed=schema.safeParse(input);
 if(!parsed.success)throw new WorkInputError('Check your selection, titles and assignee. Choose up to 25 emails.');
 const {items,assigneeId}=parsed.data;
 if(new Set(items.map(i=>i.officeKey)).size!==items.length)throw new WorkInputError('Choose each email only once.');
 return items.map(({officeKey,title,dueDate})=>({
  officeKey,task:parseWorkCreate({title,dueDate,assigneeId,category:'Outlook',notes:'Selected from flagged Outlook email. Check the original before acting.'})
 }));
}

export async function createOutlookTasks(ctx:AuthorizedContext,input:unknown){
 const selection=parseOutlookTasks(input);
 const {organizationId}=ctx,assigneeId=selection[0].task.assigneeId;
 const keys=selection.map(i=>officeTaskKey(i.officeKey,organizationId));
 return transaction(ctx,async tx=>{
  await requireMember(tx,ctx,WRITER);
  if(!officeRegistration(organizationId))throw new IntelligenceError('Microsoft imports are disabled for this organisation.',403);
  let assignee;
  try{assignee=await requireMember(tx,{...ctx,userId:assigneeId},WRITER);}
  catch(error){if(error instanceof IntelligenceError)throw new IntelligenceError('Choose a current approved workspace assignee.',409);throw error;}
  const existing=await tx.obligation.findMany({where:{organizationId,automationKey:{in:keys}},
   select:{id:true,title:true,automationKey:true}});
  const known=new Map(existing.map(t=>[t.automationKey,t]));
  const fresh=selection.flatMap(({task},i)=>known.has(keys[i])?[]:[{
   ...task,id:randomUUID(),organizationId,automationKey:keys[i],ownerName:assignee.email,
   dueDate:new Date(task.dueDate+'T00:00:00.000Z')
  }]);
  if(fresh.length){
   const batchId=randomUUID();
   await tx.obligation.createMany({data:fresh});
   await tx.auditEvent.createMany({data:fresh.map(t=>({
    organizationId,actorId:ctx.userId,entityType:'Obligation',entityId:t.id,action:'obligation.created',
    details:{title:t.title,assigneeId,dueDate:t.dueDate.toISOString().slice(0,10),via:'outlook_flag_selection',batchId}
   }))});
  }
  const created=new Map(fresh.map(t=>[t.automationKey,t]));
  return {organizationId,items:keys.map(k=>{
   const record=known.get(k)??created.get(k)!;
   return {id:record.id,title:record.title,reused:known.has(k)};
  })};
 });
}
