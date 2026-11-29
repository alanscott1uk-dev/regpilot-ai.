import {createHash} from 'node:crypto';
import {unstable_cache} from 'next/cache';
import {federalRegisterSample,type MarketSector} from '../horizon/market-sources';
import {euMarketSample,ukMarketSample} from '../horizon/market-publications';

export type SampleMarket='UK'|'EU'|'US';
export async function collectMarketSample(sector:MarketSector,market:SampleMarket,day:string,fetcher:typeof fetch=fetch){
 let source:string,start:string,total:number|null=null,more=false;
 let records:{id:string;title:string;url:string;date:string;detail:string}[];
 let selection:string;
 if(market==='EU'){
  const r=await euMarketSample(sector,day,fetcher);
  source=r.url;start=r.start;more=r.more;
  selection='English-language documents citing selected EU instruments, ordered by document date.';
  records=r.rows.map(row=>({id:row.number,date:row.date,title:row.title,url:row.url,detail:row.cited}));
 }else if(market==='UK'){
  const r=await ukMarketSample(sector,day,fetcher);
  source=r.url;start=r.start;total=r.total;more=r.total>r.rows.length;
  selection='GOV.UK publications from '+r.publisher+', ordered by publisher update.';
  records=r.rows.map(row=>({id:row.url,...row,detail:r.publisher}));
 }else{
  const r=await federalRegisterSample(sector,day,fetcher);
  source=r.url;start=r.start;total=r.count;more=r.count>r.rows.length;
  selection='Federal Register documents from the selected agency, ordered by publication date.';
  records=r.rows.map(row=>({id:row.number,date:row.day,title:row.title,url:row.url,detail:row.type}));
 }
 const sample={format:'regpilot-market-source-v1',market,sector,checkedAt:new Date().toISOString(),start,end:day,selection,source,total,more,records};
 return {sample,sha256:createHash('sha256').update(JSON.stringify(sample)).digest('hex')};
}
const cached=unstable_cache((sector:MarketSector,market:SampleMarket,day:string)=>collectMarketSample(sector,market,day),['regpilot-market-source-v1'],{revalidate:3600});
export const marketSample=(sector:MarketSector,market:SampleMarket)=>cached(sector,market,new Date().toISOString().slice(0,10));
