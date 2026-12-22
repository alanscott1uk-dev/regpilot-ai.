import {context,fail,readBody,reply} from '../../../../../lib/server/operations-http';
import {morningDesk,assignSourceChecks} from '../../../../../lib/server/morning-service';

export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=120;

export async function GET(request:Request){
 try{
  const ctx=await context(request,new URL(request.url).searchParams.get('organizationId'));
  return reply(await morningDesk(ctx));
 }catch(e){return fail(e);}
}
export async function POST(request:Request){
 try{
  const {organizationId,...input}=await readBody(request);
  const ctx=await context(request,organizationId);
  return reply(await assignSourceChecks(ctx,input));
 }catch(e){return fail(e);}
}
