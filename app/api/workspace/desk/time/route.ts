import {context,fail,reply,readBody} from '../../../../../lib/server/operations-http';
import {weeklyResults,timePanel,changeTime} from '../../../../../lib/server/work-measurement';

export const dynamic='force-dynamic';
export const runtime='nodejs';
export const maxDuration=120;
export async function GET(request:Request){
 try{
  const p=new URL(request.url).searchParams;
  const ctx=await context(request,p.get('organizationId'));
  return reply(p.has('taskId')?await timePanel(ctx,p.get('taskId')):await weeklyResults(ctx,p.get('week')));
 }catch(e){return fail(e);}
}
export async function POST(request:Request){
 try{
  const {organizationId,...input}=await readBody(request,8192);
  return reply(await changeTime(await context(request,organizationId),input));
 }catch(e){return fail(e);}
}
