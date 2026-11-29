import {marketSectors,type MarketSector} from '../../../../lib/horizon/market-sources';
import {marketSample,type SampleMarket} from '../../../../lib/server/market-source-sample';
export const runtime='nodejs',dynamic='force-dynamic';
export async function GET(request:Request){
 const params=new URL(request.url).searchParams,sector=params.get('sector'),market=params.get('market');
 if(!sector||!Object.hasOwn(marketSectors,sector)||!market||!['UK','EU','US'].includes(market))
  return Response.json({error:'Choose a supported market and business activity.'},{status:400});
 const expected=params.get('sha256');
 if(expected!==null&&!/^[a-f0-9]{64}$/.test(expected))return Response.json({error:'Invalid sample hash.'},{status:400});
 try{
  const result=await marketSample(sector as MarketSector,market as SampleMarket);
  if(expected!==null&&expected!==result.sha256)return Response.json({error:'The source sample has refreshed. Reload the market page to download the current reading.'},{status:409,headers:{'Cache-Control':'no-store'}});
  return Response.json(result,{headers:{'Content-Disposition':'attachment; filename="regpilot-'+market+'-'+sector+'-'+result.sample.end+'.json"','Cache-Control':'no-store'}});
 }catch{return Response.json({error:'Official source unavailable.'},{status:503,headers:{'Cache-Control':'no-store'}});}
}
