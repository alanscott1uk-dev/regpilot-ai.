import {context,readBody,reply,fail} from '../../../../lib/server/operations-http';
import {marketRoutingWorkspace,changeMarketRouting} from '../../../../lib/server/market-routing-review';
export const dynamic='force-dynamic',maxDuration=120;
export async function GET(request:Request){try{return reply(await marketRoutingWorkspace(await context(request,new URL(request.url).searchParams.get('organizationId'))));}catch(e){return fail(e);}}
export async function POST(request:Request){try{return reply(await changeMarketRouting(await context(request,new URL(request.url).searchParams.get('organizationId')),await readBody(request,60000)));}catch(e){return fail(e);}}
