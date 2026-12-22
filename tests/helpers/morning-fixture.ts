import {catalogueEvidence} from '../../lib/horizon/text-check';
import {REGULATORY_SOURCES,officialSourceUrl} from '../../lib/regulatory-sources.mjs';
import {PUBLISHERS,type HorizonReport} from '../../lib/horizon/model';

export function morningFixture(failed=['ico-accountability','sepa-waste-duty'],now=Date.now()-1000){
 const stamp=new Date(now).toISOString(),commit='e'.repeat(40),runId='412';
 const results=REGULATORY_SOURCES.map(s=>{
  const manual=s.refreshMode==='manual',missing=failed.includes(s.id);
  return {id:s.id,url:officialSourceUrl(s),checkedAt:manual?null:stamp,
   state:manual?'manual-refresh':missing?'unavailable':'text-retrieved',textHash:manual||missing?null:'c'.repeat(64),
   characters:manual||missing?0:190,...(s.id==='ico-accountability'&&missing?{httpStatus:403}:{})};
 });
 const automatic=results.filter(x=>x.state!=='manual-refresh').length;
 const probe={format:'regpilot-official-source-probe-v1',runId,commit,checkedAt:stamp,total:results.length,
  automatic,manualRefresh:results.length-automatic,unavailable:failed.length,textRetrieved:automatic-failed.length,results};
 const report:HorizonReport={format:'regpilot-horizon-v1',runId,codeCommit:commit,generatedAt:stamp,
  windowStart:new Date(now-30*86400000).toISOString(),previousAvailable:true,
  pipeline:{cadenceMinutes:60,durationMs:3,requests:23,retries:0,retentionLimited:false,history:[]},
  feeds:PUBLISHERS.map(p=>({id:p.id,state:'available',checkedAt:stamp,total:1,retrieved:1,reason:null})),
  items:[{id:'a'.repeat(32),revision:'b'.repeat(32),path:'/guidance/demo',url:'https://www.gov.uk/guidance/demo',
   title:'Fictional alert',summary:'Test only',documentType:'notice',kind:'Safety alert',publisherIds:['mhra'],
   updatedAt:stamp,firstSeenAt:stamp,observedAt:stamp,discovery:'METADATA_UPDATED'}],limitations:[]};
 const pair=catalogueEvidence(probe,report)!;
 report.limitations.push(pair.note,pair.receipt);
 return report;
}
