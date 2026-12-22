import {catalogueHealth} from '../../../../lib/horizon/text-check';
import {coverage} from '../../../../lib/horizon/briefing';
import {readMonitoredHorizon} from '../../../../lib/server/horizon-service';
import {reply} from '../../../../lib/server/intelligence-http';
export const maxDuration=120;export const runtime='nodejs';export const dynamic='force-dynamic';
export async function GET(){
 try{const {report,primary}=await readMonitoredHorizon(),now=Date.now(),health=coverage(report,now),state=health.state;
  const texts=catalogueHealth(primary,now);
  return reply({state,coverage:health,texts,generatedAt:report.generatedAt,ageSeconds:Math.max(0,Math.floor((now-Date.parse(report.generatedAt))/1000)),cadenceMinutes:report.pipeline?.cadenceMinutes||360,publications:report.items.length,publishers:report.feeds.map(({id,state,retrieved,total,reason,checkedAt,retryAt})=>({id,state,retrieved,total,reason,checkedAt,retryAt:retryAt??null})),recentPublishedRuns:report.pipeline?.history||[],limitation:'Published-run history and metadata freshness only; not an uptime or legal coverage guarantee.'},state==='stale'||state==='degraded'||texts.state!=='current'?503:200);
 }catch{return reply({state:'unavailable',error:'Public collection health unavailable'},503);}
}
