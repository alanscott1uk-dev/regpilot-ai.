'use client';
import {MIN_RESEARCH_QUESTION, publicationResearchHref} from "../../lib/regulatory/publication-query.mjs";
import {useCallback,useEffect,useMemo,useState} from 'react';
import {PUBLISHERS,rankItem,describeFeedIssue,type HorizonItem,type HorizonReport} from '../../lib/horizon/model';
import {useWorkspaceContext,workspaceHref} from '../../lib/client/workspace-context';
import {horizonTopics, otherNationMedicine, weeklyDeviceCircular, businessView, businessLabels, wholesaleView, businessViewReason, searchPhrases, sameHorizonFilters, matchesHorizonView, matchingPhrase, type HorizonFilters, type HorizonWatch, type WatchlistMutation} from '../../lib/horizon/watchlists';
import {applicationProvisionUrl} from '../../lib/horizon/instrument-series';
import {matchesReviewedScope,type ReviewedSiteScope} from '../../lib/horizon/reviewed-shortlist';
import {ApplicabilityAssessment} from './applicability-assessment';
import {WatchlistControls} from './watchlist-controls';
import {coverage,observationIssue,reviewBoard,reviewContext,reviewPrompt,snapshotOf,type Lane,type OpenReview,type Review} from '../../lib/horizon/briefing';
import {CapacityPanel} from './capacity';
import {Evidence,FollowUp,PreviousReview,Queue} from './review-brief';
import ui from './horizon.module.css';
type Workspace={openReviews?:OpenReview[];moreReviews?:boolean;watchlists:HorizonWatch[];role:string;members:{id:string;email:string}[];activities:string[];decisions:(Review&{notes:string;watchlist?:{name:string;version:number;matchedPhrase:string|null}})[];limited:boolean};
const date=(s:string)=>new Date(s).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'});
export default function Horizon(){
 const context=useWorkspaceContext();
 const [report,setReport]=useState<HorizonReport|null>(null),[state,setState]=useState('loading'),[error,setError]=useState(''),[loading,setLoading]=useState(true);
 const load=useCallback(async(signal?:AbortSignal)=>{setLoading(true);try{const r=await fetch('/api/horizon',{cache:'no-store',signal}),data=await r.json();if(!r.ok)throw Error(data.error||'Feed unavailable');if(signal?.aborted)return;setReport(data.report);setState(data.state);setError('');}catch(e){if(!signal?.aborted){setError(e instanceof Error?e.message:'Feed unavailable');setState('unavailable');}}finally{if(!signal?.aborted)setLoading(false);}},[]);
 useEffect(()=>{const a=new AbortController();void load(a.signal);return()=>a.abort();},[load]);
 return <HorizonDesk key={context.revision} context={context} report={report} state={state} error={error} loading={loading} reloadReport={load}/>;
}
type DeskProps = {
 context: ReturnType<typeof useWorkspaceContext>;
 report: HorizonReport|null;
 state: string;
 error: string;
 loading: boolean;
 reloadReport: () => Promise<void>;
};
function HorizonDesk({context,report,state:remoteState,error,loading,reloadReport}:DeskProps){
 const [now,setNow]=useState(Date.now),[lane,setLane]=useState<Lane>('all'),[watched,setWatched]=useState(false);
 useEffect(()=>{
  const tick=()=>setNow(Date.now());
  tick();
  const timer=setInterval(tick,30000);
  document.addEventListener('visibilitychange',tick);
  return ()=>{clearInterval(timer);document.removeEventListener('visibilitychange',tick);};
 },[report]);
 const health=useMemo(()=>report?coverage(report,now):null,[report,now]);
 const state=remoteState==='unavailable'||remoteState==='stale'?remoteState:health?.state??remoteState;
 const {organisations:orgs, organizationId:orgId, chooseOrganization:setOrgId, request, capture}=context;
 const [search,setSearch]=useState(''),[publisher,setPublisher]=useState(''),[kind,setKind]=useState<HorizonFilters['kind']>(''),[topic,setTopic]=useState(''),[updatedWithin,setUpdatedWithin]=useState<HorizonFilters['updatedWithin']>('window'),[changedOnly,setChangedOnly]=useState(false),[onlyOpen,setOnlyOpen]=useState(false),[limit,setLimit]=useState(20);
 const [workspace,setWorkspace]=useState<Workspace|null>(null),[workspaceLoading,setWorkspaceLoading]=useState(false);
 const [siteView,setSiteView]=useState<HorizonFilters['siteView']>();
 useEffect(()=>{const selected=businessView.safeParse(new URLSearchParams(window.location.search).get('view'));if(selected.success)setSiteView(selected.data);},[]);
 const [review,setReview]=useState<ReviewedSiteScope|null>(null);
 const activeReview=review&&siteView===review.profile&&workspace&&['ADMIN','OWNER'].includes(workspace.role)?review:null;
 const reviewedRows=useMemo(()=>new Map((activeReview?.rows??[]).map(row=>[row.url,row])),[activeReview]);
 const missingReviewed=useMemo(()=>{
  const current=new Set(report?.items.filter(i=>i.observedAt===report.generatedAt).map(i=>i.url));
  return activeReview?.rows.filter(row=>row.missing&&row.applies&&!current.has(row.url))??[];
 },[activeReview,report]);
 const [selectedWatch,setSelectedWatch]=useState<HorizonWatch|null>(null);
 const [selected,setSelected]=useState<HorizonItem|null>(null),[owner,setOwner]=useState(''),[due,setDue]=useState(new Date(Date.now()+7*86400000).toISOString().slice(0,10)),[notes,setNotes]=useState(''),[ack,setAck]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const readWorkspace=useCallback(async(signal?:AbortSignal)=>{
  const valid=capture();
  const data:Workspace=await request('/api/workspace/horizon?organizationId='+encodeURIComponent(orgId),{signal});
  if(!signal?.aborted&&valid()){setWorkspace(data);setOwner(previous=>data.members.some(member=>member.id===previous)?previous:data.members[0]?.id||'');}
  return data.watchlists;
 },[capture,orgId,request]);
 useEffect(()=>{if(!orgId)return;const a=new AbortController();setWorkspaceLoading(true);
  void readWorkspace(a.signal).catch(e=>{if(!a.signal.aborted)setMessage(e.message);}).finally(()=>{if(!a.signal.aborted)setWorkspaceLoading(false);});
  return ()=>a.abort();
 },[orgId,readWorkspace]);
 const filters=useMemo<HorizonFilters>(()=>({...(siteView?{siteView}:{}),publisher,kind,topic,phrases:searchPhrases(search),updatedWithin,onlyOpen,changedOnly}),[siteView,publisher,kind,topic,search,updatedWithin,onlyOpen,changedOnly]);
 function applyFilters(view:HorizonFilters){
  setLane('all');setWatched(false);
  setReview(null);
  setSiteView(view.siteView);setPublisher(view.publisher);setKind(view.kind);setTopic(view.topic);setSearch(view.phrases.join(', '));
  setUpdatedWithin(view.updatedWithin);setOnlyOpen(view.onlyOpen);setChangedOnly(view.changedOnly);setSelected(null);setAck(false);setNotes('');
 }
 async function saveWatchlist(change:WatchlistMutation):Promise<HorizonWatch>{
  const valid=capture();
  const saved:HorizonWatch=await request('/api/workspace/horizon/watchlists?organizationId='+encodeURIComponent(orgId),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(change)});
  if(valid())setWorkspace(w=>w?{...w,watchlists:[...w.watchlists.filter(row=>row.id!==saved.id),...(saved.archived?[]:[saved])].sort((a,b)=>a.name.localeCompare(b.name))}:w);
  return saved;
 }
 const hasWatches=!!workspace?.watchlists.some(w=>!w.archived);
 useEffect(()=>{if(!hasWatches)setWatched(false);},[hasWatches]);
 useEffect(()=>setLimit(20),[filters,lane,watched]);
 const topics=topic?[topic]:workspace?.activities||[];
 const decisions=useMemo(()=>new Map((workspace?.decisions||[]).map(d=>[d.itemId+':'+d.revision,d])),[workspace]);
 const signalsFor=useMemo(()=>reviewContext(workspace?.decisions??[],workspace?.watchlists??[]),[workspace]);
 const ranked=useMemo(()=>(report?.items||[])
  .map(item=>({item,...rankItem(item,topics),signals:signalsFor(item,report!.generatedAt),issue:observationIssue(item,report!,state)})).sort((a,b)=>b.score-a.score||b.item.updatedAt.localeCompare(a.item.updatedAt)||a.item.id.localeCompare(b.item.id)),[report,topic,workspace,signalsFor,state]);
 const filtered=useMemo(()=>ranked.filter(({item,signals})=>matchesReviewedScope(item,filters,report!.generatedAt,!!signals.decision,reviewedRows.get(item.url))),[ranked,filters,report,reviewedRows]);
 const {items,counts}=useMemo(()=>reviewBoard(filtered,lane,watched&&hasWatches),[filtered,lane,watched,hasWatches]);
 const deviceCirculars=useMemo(()=>siteView==='scottish-medicines-only'&&report?report.items.filter(item=>weeklyDeviceCircular(item)&&matchesHorizonView(item,{...filters,siteView:undefined},report.generatedAt,decisions.has(item.id+':'+item.revision))):[],[report,siteView,filters,decisions]);
 const otherNations=useMemo(()=>wholesaleView.safeParse(siteView).success&&report?report.items.filter(item=>otherNationMedicine(item)&&matchesHorizonView(item,{...filters,siteView:undefined},report.generatedAt,decisions.has(item.id+':'+item.revision))):[],[report,siteView,filters,decisions]);
 const canWrite=!!workspace&&['OWNER','ADMIN','EDITOR'].includes(workspace.role);
 function select(item:HorizonItem){setSelected(item);setNotes('');setAck(false);setMessage('');}
 async function decide(action:'queue'|'dismiss'){
  if(!selected||!canWrite||busy||loading||!report)return;
  const issue=observationIssue(selected,report,state==='unavailable'?state:coverage(report,Date.now()).state);
  if(issue){setMessage(issue);return;}
  const org=orgId,valid=capture();setBusy(true);setMessage('');
  try{
   const watch=selectedWatch&&sameHorizonFilters(selectedWatch.filters,filters)&&matchesHorizonView(selected,filters,report!.generatedAt,decisions.has(selected.id+':'+selected.revision))?{id:selectedWatch.id,version:selectedWatch.version}:null;
   const result=await request('/api/workspace/horizon',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({
    organizationId:org,itemId:selected.id,revision:selected.revision,action,notes,reviewAcknowledged:ack,
    ...(watch?{watchlist:watch}:{}),...(action==='queue'?{ownerId:owner,dueDate:due}:{})
   })});
   if(!valid())return;
   if(result.reused)await readWorkspace();
   else setWorkspace(w=>w?{...w,decisions:[{itemId:selected.id,revision:selected.revision,state:result.state,taskId:result.taskId||null,notes,snapshot:snapshotOf(selected),watchlist:result.watchlist},...w.decisions.filter(d=>d.itemId!==selected.id||d.revision!==selected.revision)]}:w);
   let syncWarning='';
   if(!result.reused&&action==='queue'){
    try{await readWorkspace();}catch{syncWarning=' Reload the workspace to refresh outstanding tasks.';}
   }
   if(!valid())return;
   setSelected(null);setMessage(result.reused?'Existing review decision found.':action==='queue'?'Review task created with the selected owner and date.'+syncWarning:'This publication revision was dismissed with your rationale.');
  }catch(e){if(valid())setMessage(e instanceof Error?e.message:'Could not save review');}finally{if(valid())setBusy(false);}
 }
 return <div className={ui.page}><header className={ui.top}><a href='/workbench' className={ui.brand}>RegPilot <span>AI</span></a><nav aria-label='Workspace navigation'><a href={workspaceHref('/team/intelligence',orgId)}>Impact review</a><a href={workspaceHref('/team/operations',orgId)}>Operations</a><a href='/team/sources'>Source history</a><a href='/team/changes'>Change response</a><a href='/team/setup'>Workspace setup</a></nav></header>
 <main className={ui.main}><header className={ui.hero}><div><span className={ui.eyebrow}>REGULATORY HORIZON FEED</span><h1>Regulatory <em>briefing</em></h1><p>See which publications match your business, compare revisions and assign a review to your team.</p>
 {report&&<a href="#review-queue">Jump to review queue ↓</a>}</div><aside className={ui.pulse}><span className={ui.status}>{loading?'CHECKING FEED':state.toUpperCase()}</span><strong>{report?.items.length??'—'}</strong><span>publication records · last 30 days</span><small>{report?'Collected '+new Date(report.generatedAt).toLocaleString('en-GB',{timeZone:'UTC',dateStyle:'medium',timeStyle:'short'})+' UTC':'Waiting for verified collection'}</small><button onClick={()=>void reloadReport()} disabled={loading}>Refresh feed</button></aside></header>
 {context.error&&context.signedIn&&<p className={ui.alert} role='alert'>{context.error}</p>}
 {error&&<p className={ui.alert} role='alert'>{error}</p>}
 {workspace&&<CapacityPanel key={orgId+':'+workspace.decisions.length} orgId={orgId} request={request}/>}
 {workspace?.openReviews&&<FollowUp open={workspace.openReviews} more={!!workspace.moreReviews} orgId={orgId} now={now}/>}
 {report&&<><div className={ui.context}><p><b>Discovery only.</b> Verify obligations and deadlines at the source. Priority reflects document category and selected activities.</p>{health?.reserve?<a href="/api/horizon/health" target="_blank" rel="noreferrer">Recovery details ↗</a>:<a href={report.runId?'https://github.com/alanscott1uk-dev/regpilot-ai./actions/runs/'+report.runId:report.collectionMode==='ON_DEMAND_PREVIEW'?'https://github.com/alanscott1uk-dev/regpilot-ai./actions/workflows/official-source-probe.yml':'https://github.com/alanscott1uk-dev/regpilot-ai./actions/workflows/continuous-public-watch.yml'} target='_blank' rel='noreferrer'>View collection runs ↗</a>}</div>
 {health&&<Evidence health={health}/>}
 <details className={ui.health}>
   <summary>{report.feeds.filter(f=>f.state!=='unavailable').length} of {report.feeds.length} publisher feeds responded · {report.feeds.filter(f=>f.state==='limited').length} limited · {report.feeds.filter(f=>f.state==='unavailable').length} unavailable</summary>
   <div>{report.feeds.map(feed=><p key={feed.id}>
     <b>{PUBLISHERS.find(p=>p.id===feed.id)?.name}</b>
     <span>{feed.state} · {feed.retrieved} of {feed.total??'unknown'} results</span>
     {feed.reason&&<span>{describeFeedIssue(feed.reason)}</span>}
     {feed.state!=='available'&&<span>Last checked {new Date(feed.checkedAt).toLocaleString('en-GB',{timeZone:'UTC'})} UTC</span>}
     {feed.retryAt&&<span>Retry after {new Date(feed.retryAt).toLocaleString('en-GB',{timeZone:'UTC'})} UTC</span>}
   </p>)}</div>
   <small>{report.collectionMode==='ON_DEMAND_PREVIEW'?'This staging release checks the sources on demand and caches its result for one hour.':'The published feed follows a collection schedule. Check its actual age above.'} Each collection reads up to 2,000 results per selected publisher. When a feed is unavailable, retained publications keep their earlier observation time.</small>
 </details>
 {report.pipeline&&<details className={ui.health}><summary>Collection reliability · {report.pipeline.requests} reads · {report.pipeline.retries} retries · {report.pipeline.history.length} earlier published runs</summary><p>Latest collection took {Math.ceil(report.pipeline.durationMs/1000)} seconds. This feed becomes stale after three hours. The history includes published runs only.</p><div>{report.pipeline.history.slice(0,12).map(h=><p key={h.generatedAt}><b>{new Date(h.generatedAt).toLocaleString('en-GB',{timeZone:'UTC'})} UTC</b><span>{h.publications} records · {h.unavailable} unavailable · {h.limited} limited</span></p>)}</div><a href='/api/horizon/health' target='_blank' rel='noreferrer'>Machine-readable collection health ↗</a></details>}
 <p><a href="/horizon/markets">Browse regulatory sources by market and business activity</a> · <a href="/horizon/coverage">Check discovery against six official publication indexes</a> · <a href="/horizon/medicine-alerts">Check medicines and device alert routing</a></p>
 {siteView&&<><p>{businessLabels[siteView]} · Review the source and its territorial scope before assigning an obligation.</p>
 {siteView==='scottish-medicines-only'&&<details className={ui.health}><summary>Weekly medical device circulars ({deviceCirculars.length})</summary><p>Use this list if you also handle a device or receive a manufacturer notice. Mixed notices remain in the main review list.</p><ul>{deviceCirculars.map(item=><li key={item.id}><a href={item.url}>{item.title}</a></li>)}</ul><a href="/horizon/medicine-alerts">Check this routing against the MHRA’s published categories</a></details>}
 {otherNations.length>0&&<details className={ui.health}><summary>Medicines instruments naming another UK nation only ({otherNations.length})</summary><ul>{otherNations.map(item=><li key={item.id}><strong>{item.title}</strong><p>{item.asMadeApplication!.wording}</p><a href={applicationProvisionUrl(item.url,item.asMadeApplication!)} target='_blank' rel='noreferrer'>Read the application clause as made ↗</a></li>)}</ul></details>}</>}
 {siteView&&workspace&&['ADMIN','OWNER'].includes(workspace.role)&&<ApplicabilityAssessment key={orgId+siteView} workspace={context} profile={siteView} onApply={value=>{setReview(value);setSelected(null);setLimit(20);}}/>
 }
 {activeReview&&<section className={ui.health}><h3>Independently reviewed site shortlist</h3><p>{activeReview.scope} · Reviewed {date(activeReview.reviewedAt)}. Decisions apply to matching publication revisions.</p>
 <button type="button" onClick={()=>{setReview(null);setSelected(null);}}>Return to standard shortlist</button>
 {missingReviewed.length>0&&<><h4>Applicable publications missing from the current feed</h4><ul>{missingReviewed.map(row=><li key={row.url}><a href={row.url} target="_blank" rel="noreferrer">{row.title}</a> · {row.reason}</li>)}</ul></>}</section>}
 {workspace&&<WatchlistControls selected={selectedWatch} setSelected={setSelectedWatch} watches={workspace.watchlists} filters={filters} organizationId={orgId} canManage={['ADMIN','OWNER'].includes(workspace.role)} apply={applyFilters} save={saveWatchlist} reload={readWorkspace}/>}
 <section className={ui.filters} aria-label='Publication filters'><label>Business view<select value={siteView??''} onChange={e=>{setSiteView(businessView.safeParse(e.target.value).data);setSelected(null);}}><option value=''>All publications</option>{businessView.options.filter(key=>!wholesaleView.safeParse(key).success||key===siteView).map(key=><option key={key} value={key}>{businessLabels[key]}</option>)}</select></label><label>Search<input aria-label="Search" maxLength={640} aria-describedby="phrase-help" value={search} onChange={e=>setSearch(e.target.value)} placeholder='e.g. product safety, data protection'/><small id="phrase-help">Separate alternative words or phrases with commas.</small></label><label>Publisher<select aria-label="Publisher" value={publisher} onChange={e=>setPublisher(e.target.value)}><option value=''>All publishers</option>{PUBLISHERS.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label><label>Document category<select aria-label="Document category" value={kind} onChange={e=>setKind(e.target.value as HorizonFilters['kind'])}><option value=''>All categories</option>{['Safety alert','Medicine shortage','Consultation','Regulation or decision','Guidance','Policy','News','Other publication'].map(k=><option key={k}>{k}</option>)}</select></label><label>Activity focus<select aria-label="Activity focus" value={topic} onChange={e=>setTopic(e.target.value)}><option value=''>{workspace?'Use workspace activities':'All activities'}</option>{horizonTopics.map(t=><option key={t} value={t}>{t.replaceAll('-',' ')}</option>)}</select></label><label>Publisher updated<select aria-label="Publisher updated" value={updatedWithin} onChange={e=>setUpdatedWithin(e.target.value as HorizonFilters['updatedWithin'])}><option value="window">Full collection window</option><option value="day">Past 24 hours</option><option value="week">Past 7 days</option></select></label><label className={ui.check}><input type='checkbox' checked={changedOnly} onChange={e=>setChangedOnly(e.target.checked)}/>New or updated in this collection</label></section>
 <section className={ui.workspace} aria-label='Review workspace'>{orgs.length?<><label>Workspace<select aria-label="Workspace" value={orgId} onChange={e=>setOrgId(e.target.value)}><option value='' disabled>Choose a workspace</option>{orgs.map(o=><option key={o.id} value={o.id}>{o.name}</option>)}</select></label><label className={ui.check}><input type='checkbox' checked={onlyOpen} onChange={e=>setOnlyOpen(e.target.checked)}/>Awaiting a decision</label><span>{workspaceLoading?'Loading review permissions…':!workspace?'Review workspace unavailable.':canWrite?'Assign owned reviews or record a dismissal.':'Read-only workspace access.'}</span></>:<p>Browse the live feed freely. <a href='/team/setup'>Sign in and choose a workspace</a> to assign review work.</p>}</section>
 {workspace?.limited&&<p className={ui.alert}>The latest 500 review decisions are displayed. Older decisions may not be shown; duplicate task prevention remains enforced when saving.</p>}
 {message&&<p className={ui.message} role='status'>{message}</p>}
 <Queue counts={counts} items={items} lane={lane} watched={watched} select={key=>{setLane(key);setSelected(null);}}
  toggle={()=>{setWatched(v=>!v);setSelected(null);}} hasWatches={hasWatches} report={report} limited={!!workspace?.limited} waiting={loading||workspaceLoading}/>
 <div className={ui.results} aria-live="polite"><h2>{items.length} publications</h2><span>Sorted by review priority, then publisher update</span></div>
 <section aria-label='Publications' className={ui.cards}>{items.slice(0,limit).map(row=>{
 const {item,reasons,signals,issue}=row,decision=decisions.get(item.id+':'+item.revision);
 const reviewable=canWrite&&!loading&&!issue;
 return <article key={item.id} className={ui.card}><div className={ui.tags}><span>{item.kind}</span><span>{item.discovery.replaceAll('_',' ').toLowerCase()}</span>{decision&&<span>{decision.state}</span>}{issue&&<span>Check source</span>}{signals.prior&&<span>Different revision</span>}</div><h3><a href={item.url} target='_blank' rel='noreferrer'>{item.title} ↗</a></h3><p>{siteView&&<span>{reviewedRows.get(item.url)?.revision===item.revision?'Site reviewer · '+reviewedRows.get(item.url)!.reason:businessViewReason(item,siteView)} · </span>}{item.summary||'Open the official publication to inspect its contents.'}</p>{item.asMadeApplication&&<p>{item.asMadeApplication.wording} <a href={applicationProvisionUrl(item.url,item.asMadeApplication)} target='_blank' rel='noreferrer'>Read the application clause as made ↗</a></p>}<div className={ui.meta}>{item.publisherIds.map(id=>PUBLISHERS.find(p=>p.id===id)?.name).join(' · ')}<br/>Publisher update {date(item.updatedAt)} · Observed {date(item.observedAt)}</div><p className={ui.reason}>Why surfaced: {reasons.join('; ')}.{filters.phrases.length>0&&<> Matched “{matchingPhrase(item,filters.phrases)}”.</>}</p>{issue&&<p className={ui.alert}>{issue}</p>}
 {signals.matches.length>0&&<p className={ui.match}>Matches · {signals.matches.map(w=>w.name).join(' · ')}</p>}
 {signals.opportunity&&<p className={ui.match}>Potential opportunity · “{signals.opportunity}” · Verify eligibility and closing date.</p>}
 <PreviousReview row={row} orgId={orgId}/>
 {decision?.watchlist&&<p>Reviewed from {decision.watchlist.name}, version {decision.watchlist.version}{decision.watchlist.matchedPhrase&&<> · Matched “{decision.watchlist.matchedPhrase}”</>}</p>}<div className={ui.cardActions}>{decision?.taskId?<a href={workspaceHref('/team',orgId,{taskId:decision.taskId})}>Open assigned review</a>:<button onClick={()=>select(item)} disabled={!reviewable||busy}>{decision?.state==='dismissed'?'Reconsider revision':'Review publication'}</button>}<a href={item.url} target='_blank' rel='noreferrer'>Official source ↗</a></div>
 {selected?.id===item.id&&selected.revision===item.revision&&reviewable&&<form className={ui.review} onSubmit={e=>{e.preventDefault();void decide('queue')}}><h4>Review context and ownership</h4>
 <p>{reviewPrompt(item,signals)}</p>
 <button type="button" disabled={!!notes||busy} onClick={()=>setNotes(reviewPrompt(item,signals))}>Use suggested checks</button><label>Responsible person<select aria-label="Responsible person" value={owner} onChange={e=>setOwner(e.target.value)} required>{workspace?.members.map(m=><option key={m.id} value={m.id}>{m.email}</option>)}</select></label><label>Internal review date<input type='date' value={due} onChange={e=>setDue(e.target.value)} required/></label><label>Rationale / what needs checking<textarea value={notes} onChange={e=>setNotes(e.target.value)} minLength={20} maxLength={800} required rows={3}/></label><label className={ui.check}><input type='checkbox' checked={ack} onChange={e=>setAck(e.target.checked)}/>I understand this is a review decision, not acceptance of a legal obligation.</label><div className={ui.cardActions}><button type='submit' disabled={busy||!ack||notes.trim().length<20||!owner}>Create review task</button><button type='button' disabled={busy||!ack||notes.trim().length<20} onClick={()=>void decide('dismiss')}>Dismiss this revision</button><button type='button' onClick={()=>setSelected(null)} disabled={busy}>Cancel</button></div></form>}</article>})}</section>
 {!items.length&&<p className={ui.empty}>No recent publications match these filters. {search.trim().length>=MIN_RESEARCH_QUESTION&&<a href={publicationResearchHref(search)}>Ask RegPilot about this topic in published guidance</a>}</p>}
 {items.length>limit&&<button className={ui.more} onClick={()=>setLimit(n=>n+20)}>Show 20 more</button>}
 <footer className={ui.foot}>{report.limitations.filter(s=>!s.startsWith('Catalogue coverage v1|')).map(s=><p key={s}>{s}</p>)}<a href='https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/' target='_blank' rel='noreferrer'>Open Government Licence v3.0 ↗</a></footer></>}
 </main></div>;
}
