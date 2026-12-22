import {coverage,observationIssue,reviewContext,reviewPrompt,differences,type Review} from './briefing';
import {rankItem,reportState,type HorizonReport} from './model';
import type {HorizonWatch} from './watchlists';

type Profile={activities:string[];watchlists:HorizonWatch[];decisions:Review[];limited:boolean};
export type Priority={
 id:string;revision:string;title:string;kind:string;url:string;summary:string;updatedAt:string;
 reasons:string[];checks:string;watchlist?:{id:string;version:number};changedFields:string[];
};

// Rank only observed, undecided revisions. Keep held matches separate so a stale
// source cannot disappear from the denominator or create new review work.
export function morningReview(report:HorizonReport,profile:Profile,now=Date.now()){
 const context=reviewContext(profile.decisions,profile.watchlists);
 const state=now-Date.parse(report.generatedAt)>10800000?'stale':reportState(report,now),health=coverage(report,now);
 const rows:Array<{priority:Priority;score:number}>=[];
 let held=0;
 for(const item of report.items){
  const signals=context(item,report.generatedAt);
  if(signals.decision)continue;
  const {suggested,score}=rankItem(item,profile.activities);
  const watch=signals.matches[0];
  if(!signals.prior&&!watch&&!(suggested&&(signals.changed||signals.safety)))continue;
  if(observationIssue(item,report,state)){held++;continue;}
  const reasons:string[]=[];
  if(signals.safety)reasons.push('Safety or supply notice');
  if(signals.prior)reasons.push('Previously reviewed publication has a new revision');
  if(watch)reasons.push('Watchlist · '+watch.name);
  if(suggested)reasons.push('Publisher matches a business activity');
  const priority:Priority={id:item.id,revision:item.revision,title:item.title,kind:item.kind,url:item.url,
   summary:item.summary,updatedAt:item.updatedAt,reasons,checks:reviewPrompt(item,signals),
   changedFields:signals.prior?differences(item,signals.prior)?.map(v=>v.label)??[]:[],
   ...(watch?{watchlist:{id:watch.id,version:watch.version}}:{})};
  rows.push({priority,score:score+(signals.safety?400:0)+(signals.prior?180:0)+(watch?90:0)});
 }
 rows.sort((a,b)=>b.score-a.score||Date.parse(b.priority.updatedAt)-Date.parse(a.priority.updatedAt)||
  a.priority.id.localeCompare(b.priority.id));
 return {state,generatedAt:report.generatedAt,absent:health.absent,retained:health.retained,
  freshness:health.freshness,reserve:health.reserve,held,matched:rows.length,
  limited:profile.limited,priorities:rows.slice(0,8).map(v=>v.priority)};
}
