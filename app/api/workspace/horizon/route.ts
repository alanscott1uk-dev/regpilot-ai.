import {reviewCapacity} from '../../../../lib/server/review-capacity';
import {context,reply,fail,readBody} from '../../../../lib/server/operations-http';
import {horizonWorkspace,triageHorizon} from '../../../../lib/server/horizon-service';
export const maxDuration=120;export const runtime='nodejs';export const dynamic='force-dynamic';
export async function GET(request:Request){
 try{
  const query=new URL(request.url).searchParams;
  const ctx=await context(request,query.get('organizationId'));
  return reply(query.get('view')==='capacity'?await reviewCapacity(ctx):await horizonWorkspace(ctx));
 }catch(e){return fail(e);}
}
export async function POST(request:Request){try{const {organizationId,...input}=await readBody(request,4096);return reply(await triageHorizon(await context(request,organizationId),input));}catch(e){return fail(e);}}
