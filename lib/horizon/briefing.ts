import {PUBLISHERS, reportState, type HorizonItem, type HorizonReport} from './model';
import {matchingPhrase, matchesHorizonView, type HorizonWatch} from './watchlists';

export type Review = {
  itemId: string;
  revision: string;
  state: string;
  taskId: string | null;
  decidedAt?: string;
  snapshot?: ReturnType<typeof snapshotOf>;
};

export const lanes = {
  all: 'All results',
  priority: 'Review first',
  changed: 'Reassess',
  leads: 'Opportunities',
  held: 'Check source',
  assigned: 'Assigned',
} as const;
export type Lane = keyof typeof lanes;

const opportunityTerms = [
  'funding opportunity', 'funding competition', 'funding call', 'apply for funding',
  'grant funding', 'grant scheme', 'grants available', 'call for proposals',
  'invitation to tender', 'contract opportunity', 'procurement opportunity', 'innovation fund',
];

// An observation retained after a publisher outage must not become actionable
// just because a later index request succeeded without returning that item.
export function observationIssue(item: HorizonItem, report: HorizonReport, state: string) {
  if (state === 'unavailable') return 'Refresh failed. Check the official source before relying on this record.';
  if (state === 'stale') return 'Collection overdue. Refresh the feed before recording a decision.';
  if (item.observedAt !== report.generatedAt) return 'Retained from an earlier run. This collection did not confirm the record.';
  if (!item.publisherIds.some(id => report.feeds.some(f =>
      f.id === id && f.state !== 'unavailable' && f.checkedAt === report.generatedAt))) {
    return 'No publisher confirmed this item in the current collection.';
  }
  return null;
}

// Only measure intervals bounded by known snapshots and the current clock.
// Truncated history cannot establish uptime before the oldest available observation.
export function observedFreshness(stamps:number[],now:number){
 const times=[...new Set(stamps.filter(t=>Number.isFinite(t)&&t<=now))].sort((a,b)=>a-b);
 if(!times.length)return null;
 const hour=3600000,from=Math.max(times[0],now-168*hour);
 const observed=now-from;
 if(observed<hour)return null;
 let fresh=0;
 for(const [i,t] of times.entries()){
  fresh+=Math.max(0,Math.min(now,t+3*hour,times[i+1]??now)-Math.max(t,from));
 }
 return {hours:Math.round(observed/hour*10)/10,overdueHours:Math.round((observed-fresh)/hour*10)/10,
   snapshots:times.filter(t=>t>from).length,fullWeek:observed===168*hour};
}
export function coverage(report: HorizonReport, now: number) {
  const stamp = Date.parse(report.generatedAt);
  const history = [...new Set((report.pipeline?.history ?? []).map(h => Date.parse(h.generatedAt)))]
    .filter(t => t < stamp).sort((a,b) => b-a);
  const gaps = history.map((t,i) => ((i ? history[i-1] : stamp) - t) / 60000);
  const available = new Set(report.feeds.map(f => f.id));
  return {
    state: reportState(report, now),
    reserve:report.limitations.some(line=>line.startsWith('Independent recovery collection.')),
    freshness:report.pipeline&&!report.collectionMode?observedFreshness([stamp,...history],now):null,
    ageMinutes: Math.max(0, Math.floor((now-stamp)/60000)),
    retained: report.items.filter(i => i.observedAt !== report.generatedAt).length,
    absent: PUBLISHERS.filter(p => !available.has(p.id)).map(p => p.name),
    intervals: gaps.length,
    gapsOverThreeHours: gaps.filter(m => m > 180).length,
    longestGapMinutes: gaps.length ? Math.ceil(Math.max(...gaps)) : null,
    textCheck: report.limitations.find(line => line.startsWith('Catalogue text check · ')) ?? null,
  };
}

export function reviewContext(decisions: Review[], watches: HorizonWatch[]) {
  // The workspace returns latest first. Never treat a different revision as a current decision.
  const exact = new Map<string,Review>(), latest = new Map<string,Review>();
  for (const d of decisions) {
    if (!latest.has(d.itemId)) latest.set(d.itemId,d);
    exact.set(d.itemId+':'+d.revision,d);
  }
  const active = watches.filter(w => !w.archived);
  return (item:HorizonItem, snapshot:string) => {
    const decision = exact.get(item.id+':'+item.revision);
    const prior = decision ? undefined : latest.get(item.id);
    const matches = active.filter(w => matchesHorizonView(item,w.filters,snapshot,!!decision));
    const opportunity = matchingPhrase(item,opportunityTerms);
    const safety = item.kind === 'Safety alert' || item.kind === 'Medicine shortage';
    const changed = item.observedAt === snapshot &&
      (item.discovery === 'FIRST_SEEN' || item.discovery === 'METADATA_UPDATED');
    return {decision, prior, matches, opportunity, safety, changed};
  };
}

type Signals = ReturnType<ReturnType<typeof reviewContext>>;
export function reviewLanes(signals: Signals, issue: string | null) {
  const {decision,prior,safety,opportunity,changed,matches} = signals;
  const result: Lane[] = ['all'];
  if (decision?.taskId) result.push('assigned');
  if (issue) result.push('held');
  if (!decision && !issue) {
    if (prior) result.push('changed');
    if (safety || prior || (changed && matches.length)) result.push('priority');
    if (opportunity) result.push('leads');
  }
  return result;
}

export function reviewPrompt(item:HorizonItem, signals:Signals) {
  const action = signals.safety
    ? 'Check affected products, territories and dates against stock and supplier records. Record any immediate escalation.'
    : signals.opportunity
    ? 'Verify the current application window, eligibility and costs. Record a go or no-go recommendation.'
    : item.kind === 'Consultation'
    ? 'Check the response window and affected activities. Decide who should coordinate a response.'
    : 'Check jurisdiction, effective dates and exceptions. Identify affected controls, procedures and training.';
  return (signals.prior ? 'Compare this revision with the previous decision. Record what changed. ' : '') + action;
}

export function snapshotOf(item:HorizonItem) {
  const {title,summary,documentType,updatedAt,asMadeApplication}=item;
  return {title,summary,documentType,updatedAt,application:asMadeApplication
    ? asMadeApplication.provision+' · '+asMadeApplication.wording : ''};
}

export function differences(item:HorizonItem, prior:Review) {
  if (!prior.snapshot) return null;
  const current=snapshotOf(item);
  const labels={title:'Headline',summary:'Summary',documentType:'Publication type',
    updatedAt:'Publisher timestamp',application:'Application clause as made'};
  return (Object.keys(labels) as (keyof typeof current)[])
    .filter(key=>prior.snapshot![key]!==current[key])
    .map(key=>({label:labels[key],before:prior.snapshot![key],after:current[key]}));
}

export type BriefRow={item:HorizonItem;signals:Signals;issue:string|null};
export function reviewBoard<T extends BriefRow>(ranked:T[],lane:Lane,watched:boolean){
  const counts:Record<Lane,number>={all:0,priority:0,changed:0,leads:0,held:0,assigned:0};
  const items:T[]=[];
  for(const row of ranked){
    if(watched&&!row.signals.matches.length)continue;
    const tags=reviewLanes(row.signals,row.issue);
    for(const tag of tags)counts[tag]++;
    if(tags.includes(lane))items.push(row);
  }
  return {items,counts};
}

// Deliberate allowlist. Never spread workspace records, notes, people or watchlist criteria into the file.
export function exportBrief(report:HorizonReport,items:BriefRow[],limited:boolean) {
  return {
    format:'regpilot-review-brief-v1',collectedAt:report.generatedAt,runId:report.runId,
    decisionHistoryLimited:limited,
    scope:'Filtered discovery metadata. Check the official publication, jurisdiction and deadlines before acting.',
    textCheck:coverage(report,Date.now()).textCheck,
    records:items.map(({item,signals,issue})=>({
      title:item.title,url:item.url,revision:item.revision,publishers:item.publisherIds,
      category:item.kind,updatedAt:item.updatedAt,observedAt:item.observedAt,issue,
      review:signals.decision?.state??null,previousRevision:signals.prior?.revision??null,
      changedFields:signals.prior?differences(item,signals.prior)?.map(d=>d.label)??null:null,
      matchingLists:signals.matches.length,opportunityTerm:signals.opportunity??null,
      checks:issue??reviewPrompt(item,signals)
    }))
  };
}

export type OpenReview={
  id:string; title:string; status:string; dueDate:string; ownerName:string;
  sourceChecked:boolean; approvedFiles:number;
};
export function workSummary(open:OpenReview[],now:number){
  const utc=(ms:number)=>new Date(ms).toISOString().slice(0,10);
  const today=utc(now),week=utc(now+7*86400000);
  const overdue=open.filter(t=>t.dueDate<today);
  const dueSoon=open.filter(t=>t.dueDate>=today&&t.dueDate<=week);
  const unchecked=open.filter(t=>!t.sourceChecked);
  const withoutFiles=open.filter(t=>!t.approvedFiles);
  return {open,overdue,dueSoon,unchecked,withoutFiles};
}
