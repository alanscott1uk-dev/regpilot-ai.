import {deskConfig} from '../../../../lib/server/desk-config';
import {context,fail,reply} from '../../../../lib/server/operations-http';
export const dynamic='force-dynamic';
export async function GET(r:Request){
 try{return reply(await deskConfig(await context(r,new URL(r.url).searchParams.get('organizationId'))));}
 catch(error){return fail(error);}
}
