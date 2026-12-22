import {context,fail,readBody,reply} from '../../../../../lib/server/operations-http';
import {pendingActions,previewAction,approveAction,prepareAction,dismissAction,actionReceipt} from '../../../../../lib/server/action-review';

export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=120;

export async function GET(request:Request){
 try{
  const p=new URL(request.url).searchParams;
  const ctx=await context(request,p.get('organizationId'),true);
  if(p.has('taskId'))return reply(await actionReceipt(ctx,p.get('taskId')));
  if(!p.has('runId')&&!p.has('key')&&!p.has('controlId'))return reply(await pendingActions(ctx));
  return reply(await previewAction(ctx,{runId:p.get('runId'),key:p.get('key'),controlId:p.get('controlId')??undefined}));
 }catch(e){return fail(e);}
}

export async function POST(request:Request){
 try{
  const {organizationId,...input}=await readBody(request,8192);
  const ctx=await context(request,organizationId,true);
  if(input.prepare===true)return reply(await prepareAction(ctx,input),201);
  if(input.dismiss===true)return reply(await dismissAction(ctx,input));
  return reply(await approveAction(ctx,input),201);
 }catch(e){return fail(e);}
}
