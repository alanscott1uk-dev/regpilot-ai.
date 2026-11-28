import {mkdir,writeFile} from 'node:fs/promises';
import {marketSectors,type MarketSector} from '../lib/horizon/market-sources';
import {collectMarketSample,type SampleMarket} from '../lib/server/market-source-sample';

async function main(){
 const day=new Date().toISOString().slice(0,10);
 const sectors=Object.keys(marketSectors) as MarketSector[];
 const markets:SampleMarket[]=['UK','EU','US'];
 const results=await Promise.all(markets.map(async market=>{
  const samples=[];
  for(const sector of sectors){
   try{
    const receipt=await collectMarketSample(sector,market,day);
    samples.push({market,sector,state:'observed',...receipt});
   }catch{
    samples.push({market,sector,state:'unavailable',checkedAt:new Date().toISOString()});
   }
  }
  return samples;
 }));
 const samples=results.flat(),verified=samples.filter(sample=>sample.state==='observed').length;
 const report={format:'regpilot-market-verification-v1',day,commit:process.env.GITHUB_SHA??null,verified,attempted:samples.length,samples};
 await mkdir('artifacts',{recursive:true});
 await writeFile('artifacts/market-publication-verification.json',JSON.stringify(report,null,2)+'\n');
 console.log('Official market samples observed:',verified,'of',samples.length);
 for(const sample of samples)if(sample.state==='unavailable')console.log('Unavailable:',sample.market,sample.sector);
 if(verified!==samples.length)process.exitCode=1;
}
main().catch(()=>{process.exitCode=1;});
