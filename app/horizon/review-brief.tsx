import {useState} from 'react';
import {REGULATORY_SOURCES,officialSourceUrl} from '../../lib/regulatory-sources.mjs';
import {workSummary,type OpenReview,coverage,differences,exportBrief,lanes,type BriefRow,type Lane} from '../../lib/horizon/briefing';
import type {HorizonReport} from '../../lib/horizon/model';
import {workspaceHref} from '../../lib/client/workspace-context';
import ui from './horizon.module.css';

export function Evidence({health}:{health:ReturnType<typeof coverage>}){
 const failed=new Set(health.textCheck?.split(' Unavailable: ')[1]?.split(/ and |\./)[0].split(', ')??[]);
 const checks=REGULATORY_SOURCES.filter(source=>failed.has(source.id));
 return <section className={ui.evidence} aria-label="Collection evidence">
   <div><b>Last collection</b><span>{health.ageMinutes} min ago · {health.retained} retained records</span>
     {health.reserve&&<b>Independent recovery collection</b>}
     {health.freshness&&<span>{health.freshness.overdueHours} of {health.freshness.hours} observed hours beyond the three-hour freshness limit · {health.freshness.snapshots} updates. {health.freshness.fullWeek?'Seven-day window.':'Partial history.'}</span>}
     {health.intervals>0&&<span>{health.gapsOverThreeHours} of {health.intervals} intervals exceeded 3 hours. Longest gap {health.longestGapMinutes} min.</span>}
     {health.absent.length>0&&<details><summary>{health.absent.length} publishers outside this run</summary>{health.absent.join(' · ')}</details>}
   </div>
   <div><b>Official text availability</b><span>{health.textCheck??'No matching text check accompanied this collection.'}</span>
     {checks.map(source=><a key={source.id} target="_blank" rel="noreferrer" href={officialSourceUrl(source)}>Check {source.agency} · {source.title} ↗</a>)}
     <span>This separate check covers the source catalogue. Open each publication to verify its content.</span>
   </div>
 </section>;
}

export function PreviousReview({row,orgId}:{row:BriefRow;orgId:string}){
 const prior=row.signals.prior;
 if(!prior)return null;
 const changes=differences(row.item,prior);
 return <div className={ui.delta}>
   <strong>Previous revision · {prior.state}{prior.decidedAt?' on '+prior.decidedAt.slice(0,10):''}</strong>
   {changes?.length?<details><summary>Compare {changes.length} changed metadata {changes.length===1?'field':'fields'}</summary>
     {changes.map(change=><div key={change.label}><b>{change.label}</b><p>Previously · {change.before||'None'}</p><p>Now · {change.after||'None'}</p></div>)}
   </details>:<p>{changes?'The revision changed outside the displayed fields.':'This earlier decision has no saved publication text for comparison.'} Check the source again.</p>}
   {prior.taskId&&<a href={workspaceHref('/team',orgId,{taskId:prior.taskId})}>Open previous review</a>}
 </div>;
}

type Props={
 counts:Record<Lane,number>; lane:Lane; select:(lane:Lane)=>void;
 watched:boolean; toggle:()=>void; hasWatches:boolean; report:HorizonReport;
 items:BriefRow[]; limited:boolean; waiting:boolean;
};
export function Queue({counts,lane,select,watched,toggle,hasWatches,report,items,limited,waiting}:Props){
 function download(){
   const blob=new Blob([JSON.stringify(exportBrief(report,items,limited),null,2)],{type:'application/json'});
   const a=document.createElement('a');
   a.href=URL.createObjectURL(blob);
   a.download='regpilot-brief-'+report.generatedAt.slice(0,10)+'.json';
   a.click();
   setTimeout(()=>URL.revokeObjectURL(a.href),30000);
 }
 return <section id="review-queue" className={ui.queue} aria-label="Review queue">
   <div className={ui.queueTop}><h2>Review queue</h2>
     {hasWatches&&<label className={ui.check}><input type="checkbox" checked={watched} onChange={toggle}/>Matches any active watchlist</label>}
     <button type="button" disabled={!items.length||waiting} onClick={download}>Export filtered brief (JSON)</button>
   </div>
   <div className={ui.lanes}>{(Object.keys(lanes) as Lane[]).map(key=>
     <button type="button" key={key} aria-pressed={lane===key} onClick={()=>select(key)}>{lanes[key]}<strong>{counts[key]}</strong></button>)}</div>
   <details><summary>How the queue works</summary>
     <p>Categories overlap. Review first includes open safety and shortage notices, previously reviewed items with a different revision, and new or updated watchlist matches. Reassess compares the last visible decision with the current revision.</p>
     <p>Opportunities uses phrases in titles and summaries. Verify eligibility and dates. Check source lists records blocked from new decisions. Assigned shows revisions linked to review work, including completed work.</p>
     <p>The export includes every filtered result, source links, review status and suggested checks. It omits names of reviewers, private notes and watchlist definitions.</p>
   </details>
 </section>;
}


const workFilters={open:'All open',overdue:'Overdue',dueSoon:'Due within 7 days',unchecked:'Source unchecked',withoutFiles:'No approved files'};
export function FollowUp({open,more,orgId,now}:{open:OpenReview[];more:boolean;orgId:string;now:number}){
 const [view,setView]=useState<keyof typeof workFilters>('open');
 const [limit,setLimit]=useState(8);
 if(!open.length)return null;
 const groups=workSummary(open,now);
 return <section className={ui.follow} aria-label="Open review tasks">
   <h2>Follow up</h2>
   <p>{more?'Showing the first 100 open reviews by due date.':'Open reviews across the workspace.'} Includes older publications outside this feed. Dates are internal targets in UTC.</p>
   <div className={ui.workFilters}>{(Object.keys(workFilters) as (keyof typeof workFilters)[]).map(key=>
     <button key={key} type="button" aria-pressed={view===key} onClick={()=>{setView(key);setLimit(8);}}>{workFilters[key]} · {groups[key].length}</button>)}</div>
   {groups[view].slice(0,limit).map(t=><div key={t.id} className={ui.task}>
     <strong>{groups.overdue.includes(t)?'Overdue · ':''}{t.dueDate}</strong>
     <div><a href={workspaceHref('/team',orgId,{taskId:t.id})}>{t.title}</a>
     <div>{t.ownerName} · {t.status==='IN_PROGRESS'?'In progress':'Open'} · {t.sourceChecked?'Source checked':'Source unchecked'} · {t.approvedFiles} approved files</div></div>
   </div>)}
   {!groups[view].length&&<p>No open reviews match this filter.</p>}
   {groups[view].length>limit&&<button type="button" onClick={()=>setLimit(n=>n+8)}>Show more tasks</button>}
 </section>;
}
