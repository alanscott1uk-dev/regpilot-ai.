'use client';
import {useEffect,useRef,useState} from 'react';
import type {morningDesk} from '../../../lib/server/morning-service';
import type {Priority} from '../../../lib/horizon/morning';
import {workspaceHref} from '../../../lib/client/workspace-context';
import {DayGuide,type GuideProps} from './day-guide';
import {ActionReview} from './action-review';
import {FollowUpRecovery} from './follow-up-recovery';
import css from './desk.module.css';

type Brief=Awaited<ReturnType<typeof morningDesk>>;
export type DailyProps={org:string;admin?:boolean;requestResponse?:(path:string,init?:RequestInit)=>Promise<Response>;writable:boolean;counts:Record<string,number|undefined>;
 request:(path:string,init?:RequestInit)=>Promise<any>;openFolder:(folder:'review'|'overdue'|'gaps')=>void;
 members:{user:{id:string;email:string}}[];openTask:(id:string)=>void;updated:()=>void};
const endpoint='/api/workspace/desk/morning';
const stamp=(s:string)=>new Date(s).toLocaleString('en-GB',{timeZone:'UTC',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})+' UTC';
const textLabels={unknown:'No matching text check',stale:'Text check overdue',partial:'Some texts unavailable',current:'Automatic texts retrieved'};
const gapLabels={manual:'Manual review',unavailable:'Unavailable',denied:'Access denied'};
const feedLabels:Record<string,string>={current:'Current',limited:'Limited results',degraded:'Publisher unavailable',stale:'Overdue'};
const errorText=(e:unknown)=>e instanceof Error?e.message:'Unable to check the workspace.';
type Saved={id:string;reused:boolean;title:string};

export function Morning(props:DailyProps&GuideProps){
 const {org,request}=props;
 const [brief,setBrief]=useState<Brief>(),[tick,refresh]=useState(0),[failure,fail]=useState('');
 const [saved,receipt]=useState<Saved[]>([]);
 useEffect(()=>{
  const ac=new AbortController();
  setBrief(undefined);fail('');
  request(endpoint+'?organizationId='+encodeURIComponent(org),{signal:ac.signal}).then((b:Brief)=>{
   if(b.organizationId!==org)throw Error('Workspace changed. Refresh the desk.');
   if(!ac.signal.aborted)setBrief(b);
  }).catch(e=>{if(!ac.signal.aborted)fail(errorText(e));});
  return ()=>ac.abort();
 },[org,request,tick]);
 return <article className={css.home}>
  <DayGuide {...props}/>
  {props.admin&&<FollowUpRecovery key={props.org} org={props.org} request={props.request} openTasks={()=>props.openFolder('sources')}/>}
  <h2 className={css.moreTitle}>Updates and reviews</h2>
  {props.admin&&<ActionReview key={org} {...props}/>}
  {saved.length>0&&<div role="status" className={css.notice}><strong>{saved.filter(s=>!s.reused).length} created · {saved.filter(s=>s.reused).length} already recorded</strong>
   {saved.map(s=><div key={s.id}><button onClick={()=>props.openTask(s.id)}>Open task · {s.title} →</button></div>)}</div>}
  {failure?<p role="alert">{failure} <button className={css.secondary} onClick={()=>refresh(n=>n+1)}>Try again</button></p>:
   !brief?<p role="status">Checking publications and open follow-ups…</p>:
   <MorningPlan key={tick} {...props} data={brief} complete={rows=>{receipt(rows);refresh(n=>n+1);props.updated();}} reload={()=>refresh(n=>n+1)}/>}
 </article>;
}

export function MorningPlan({org,data,members,writable,request,openTask,complete,reload}:DailyProps&{
 data:Brief;complete:(saved:Saved[])=>void;reload:()=>void;
}){
 const {review,texts}=data;
 const [selected,set]=useState<string[]>([]),[item,choose]=useState<Priority|null>(null);
 const [owner,assign]=useState(''),[due,date]=useState(''),[notes,write]=useState('');
 const [clock,updateClock]=useState(()=>Date.now());
 useEffect(()=>{
  const sync=()=>updateClock(Date.now());
  const timer=setInterval(sync,30000);
  document.addEventListener('visibilitychange',sync);
  return ()=>{clearInterval(timer);document.removeEventListener('visibilitychange',sync);};
 },[]);
 const expired=!!review&&clock-Date.parse(review.generatedAt)>10800000;
 const overdue=!!texts.checkedAt&&clock-Date.parse(texts.checkedAt)>10800000;
 const [saving,lock]=useState(false),[error,warn]=useState(''),[confirmed,confirm]=useState(false);
 const pending=useRef(false),live=useRef(true);
 useEffect(()=>{live.current=true;return ()=>{live.current=false;};},[]);
 const gaps=texts.gaps.filter(g=>selected.includes(g.id));
 const count=item?1:gaps.length;
 const utc=new Date().toISOString().slice(0,10);
 const hasWarning=expired||overdue||!review||review.state!=='current'||texts.state!=='current'||review.absent.length>0;
 function pick(p:Priority|null){
  choose(p);write(p?.checks??'');confirm(false);set([]);warn('');
 }
 async function submit(){
  if(!writable||pending.current||!owner||!due||!confirmed||!count)return;
  pending.current=true;lock(true);warn('');
  const options=(payload:object)=>({method:'POST',headers:{'Content-Type':'application/json'},
   body:JSON.stringify({organizationId:org,ownerId:owner,dueDate:due,...payload})});
  try{
   let saved:Saved[];
   if(item){
    const result=await request('/api/workspace/horizon',options({action:'queue',itemId:item.id,revision:item.revision,
     watchlist:item.watchlist,notes:notes.trim(),reviewAcknowledged:true}));
    if(result.itemId!==item.id||result.revision!==item.revision||!result.taskId)throw Error('Check the saved review.');
    saved=[{id:result.taskId,reused:result.reused,title:item.title}];
   }else{
    const result=await request(endpoint,options({confirmed:true,items:gaps.map(({id,receipt})=>({id,receipt}))}));
    if(result.organizationId!==org||result.results?.length!==gaps.length)throw Error('Check the recorded tasks.');
    saved=gaps.map((g,i)=>({...result.results[i],title:g.title}));
   }
   if(live.current)complete(saved);
  }catch(e){if(live.current)warn(errorText(e)+' Refresh and check existing work before retrying.');}
  finally{pending.current=false;if(live.current)lock(false);}
 }
 const form=<form className={css.plan} onSubmit={e=>{e.preventDefault();void submit();}}>
  <strong>{item?'Assign a publication review':'Assign '+count+' source '+(count===1?'check':'checks')}</strong>
  {item?<label>Proposed checks<textarea required minLength={20} maxLength={800} rows={4} value={notes} onChange={e=>{write(e.target.value);confirm(false);}}/></label>:
   <ul>{gaps.map(g=><li key={g.id}>{g.agency} · {g.title}</li>)}</ul>}
  <div className={css.pair}>
   <label>Owner<select required value={owner} onChange={e=>{assign(e.target.value);confirm(false);}}>
    <option value="">Choose a member</option>{members.map(({user})=><option key={user.id} value={user.id}>{user.email}</option>)}
   </select></label>
   <label>Team due date<input type="date" min={utc} max={new Date(Date.now()+365*86400000).toISOString().slice(0,10)} required value={due} onChange={e=>{date(e.target.value);confirm(false);}}/></label>
  </div>
  <label className={css.check}><input type="checkbox" required checked={confirmed} onChange={e=>confirm(e.target.checked)}/>
   I’ve checked the selection and owner. This creates review work only. Existing tasks keep their owners.</label>
  {error&&<p role="alert" className={css.error}>{error}</p>}
  <div className={css.actions}>
   <button className={css.primary} disabled={!!item&&expired||!item&&overdue&&gaps.some(g=>g.state!=='manual')||!confirmed||!owner||!due||saving||!writable||!!item&&notes.trim().length<20}>{saving?'Saving…':'Confirm assignment'}</button>
   <button type="button" onClick={()=>pick(null)}>Cancel</button>
  </div>
 </form>;
 return <details className={css.fold}>
  <summary>Regulatory updates <span>{hasWarning?'Coverage needs checking':(review?.matched??0)+(review?.matched===1?' match':' matches')} · {texts.gaps.length} source {texts.gaps.length===1?'check':'checks'}</span></summary>
  <section className={css.sourceBar} data-warning={hasWarning}>
   <div><strong>Publication feed · {expired?'Overdue':review?feedLabels[review.state]:'Unavailable'}</strong>
    {review&&<span>{stamp(review.generatedAt)}{review.reserve?' · Recovery collection':''}</span>}</div>
   <div><strong>{textLabels[overdue?'stale':texts.state]}</strong>
    <span>{texts.checkedAt?texts.retrieved+' of '+texts.automatic+' · '+stamp(texts.checkedAt):'Automatic coverage unknown'}</span></div>
   {review?.absent.length? <p>{review.absent.length} publishers outside this run.</p>:null}
   <p>Discovery uses headlines and summaries. The separate text check covers a fixed catalogue. Verify each original before deciding what applies.</p>
  </section>
  <div className={css.actions}>
   <button onClick={reload} disabled={saving}>Refresh briefing</button>
   <a href={workspaceHref('/horizon',org)}>All publications ↗</a>
  </div>
  {(expired||overdue)&&<p role="alert" className={css.error}>The snapshot is overdue. Refresh the briefing to check the latest results before assigning.</p>}
  <fieldset disabled={saving} className={css.dayBody}>
   <h3>Priority publications{review?' · '+review.matched:''}</h3>
   {!review?<p role="alert">Current publications could not be loaded. Existing tasks are still available.</p>:<>
    {!!review.held&&<p className={css.error}>{review.held} matches held back until the publisher confirms them again.</p>}
    {review.limited&&<p role="alert">Only the most recent 500 decisions were checked. Verify earlier reviews before assigning.</p>}
    {review.matched>review.priorities.length&&<small>Showing the first {review.priorities.length} by urgency.</small>}
    {!review.matched&&<p>No confirmed matches for your activities, earlier decisions or shared watchlists in this snapshot.</p>}
    {review.priorities.map(p=><section className={css.publication} key={p.id}>
     <small>{p.kind} · {stamp(p.updatedAt)}</small>
     <strong>{p.title}</strong><p>{p.reasons.join(' · ')}</p>
     {p.changedFields.length>0&&<p>Changed fields · {p.changedFields.join(', ')}</p>}
     <details><summary>Summary and proposed checks</summary><p>{p.summary}</p><p>{p.checks}</p></details>
     <div className={css.actions}><a href={p.url} target="_blank" rel="noreferrer">Read original ↗</a>
      {writable&&item?.id!==p.id&&<button disabled={!!count||expired} onClick={()=>pick(p)}>Prepare review</button>}</div>
     {item?.id===p.id&&form}
    </section>)}
   </>}
   <h3>Source checks · {texts.gaps.length}</h3>
   {texts.state==='stale'&&<p>These results are overdue. Refresh before assigning a failed check.</p>}
   <p>Select up to 12 publications for one owner. Manual publications always need a person to read them.</p>
   {texts.gaps.map(g=><div key={g.id} className={css.gap}>
    <label className={css.check}>
     {writable&&!g.taskId&&<input type="checkbox" checked={selected.includes(g.id)}
      disabled={!!item||g.state!=='manual'&&(texts.state!=='partial'||overdue)||selected.length>=12&&!selected.includes(g.id)}
      onChange={e=>{set(e.target.checked?[...selected,g.id]:selected.filter(id=>id!==g.id));confirm(false);warn('');}}/>}
     <span><small>{gapLabels[g.state]} · {g.agency}</small><b>{g.title}</b></span>
    </label>
    <a target="_blank" rel="noreferrer" href={g.url}>Publisher ↗</a>
    {g.taskId&&<button onClick={()=>openTask(g.taskId!)}>Assigned · {g.owner} →</button>}
   </div>)}
   {gaps.length>0&&form}
   {!!data.outstanding.length&&<><h3>Earlier checks still open</h3>
    {data.outstanding.map(t=><button className={css.metric} key={t.id} onClick={()=>openTask(t.id)}>{t.title} · {t.owner} · {t.dueDate} →</button>)}</>}
   {data.moreTasks&&<p>Showing the first 100 open checks. Search the inbox for the rest.</p>}
  </fieldset>
 </details>;
}
