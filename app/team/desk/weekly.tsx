'use client';
import {useEffect,useRef,useState} from 'react';
import {duration,outcomeLabels,mondayOf,type WeekEntry} from '../../../lib/work-week';
import type {WeeklyResults,TimePanel} from '../../../lib/server/work-measurement';
import {DocumentReader} from '../evidence/document-reader';
import css from './desk.module.css';

const endpoint='/api/workspace/desk/time';
type Props={org:string;request:(path:string,init?:RequestInit)=>Promise<any>};
const errorText=(error:unknown)=>error instanceof Error?error.message:'Unable to check the timing records.';
const dateLabel=(value:string)=>new Date(value+'T12:00:00Z').toLocaleDateString('en-GB',{dateStyle:'medium',timeZone:'Europe/London'});
function useData<T extends {organizationId:string}>(props:Props,query:string,revision:number){
 const {org,request}=props,key=org+query+revision;
 const [state,set]=useState<{key:string;data?:T;error?:string}>();
 useEffect(()=>{
  const ac=new AbortController();
  request(endpoint+'?organizationId='+encodeURIComponent(org)+query,{signal:ac.signal}).then((data:T)=>{
   if(data.organizationId!==org)throw Error('Workspace changed. Refresh the Desk.');
   if(!ac.signal.aborted)set({key,data});
  }).catch(e=>{if(!ac.signal.aborted)set({key,error:errorText(e)});});
  return ()=>ac.abort();
 },[org,key,request,query]);
 return state?.key===key?state:undefined;
}
function download(data:WeeklyResults){
 const file=new Blob([JSON.stringify({format:'regpilot-timed-work-v1',basis:'Opt-in tasks grouped by start week in Europe/London. Recorded baseline minus measured active time. No payroll or accuracy estimate.',...data},null,2)],{type:'application/json'});
 const url=URL.createObjectURL(file),link=document.createElement('a');
 link.href=url;link.download='RegPilot-week-'+data.week+'.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),5000);
}
function difference(n:number){
 return n===0?'Same time':duration(Math.abs(n))+(n>0?' less':' more');
}
export function WeeklyPanel(props:Props&{openTask:(id:string,completed:boolean)=>void}){
 const [week,view]=useState(''),[tick,refresh]=useState(0),[filter,choose]=useState('all');
 const response=useData<WeeklyResults>(props,week?'&week='+encodeURIComponent(week):'',tick);
 const data=response?.data;
 if(!data)return <section className={css.letter}><h2>Weekly results</h2>{response?.error?
  <p role="alert">{response.error} <button onClick={()=>{view('');refresh(t=>t+1);}}>Return to this week</button></p>:
  <p role="status">Checking time records and completion evidence…</p>}</section>;
 const s=data.totals,max=Math.max(1,s.baseline,s.elapsed);
 const list=data.entries.filter(r=>filter==='all'||(filter==='unresolved'?r.status!=='approved':r.status==='approved'));
 function open(r:WeekEntry){props.openTask(r.taskId,['approved','review','needsCount','rejected'].includes(r.status));}
 function move(value:string){view(value);choose('all');}
 return <article className={css.letter}>
  <small>{data.scope==='team'?'Team':'My work'} · {data.week===data.current?'Week in progress':'Week started '+dateLabel(data.week)} · London time</small>
  <h2>Weekly results</h2>
  <div className={css.weekNav}><button className={css.secondary} onClick={()=>move(data.previous)}>‹ Previous week</button>
   <b>{dateLabel(data.week)} – {dateLabel(data.sunday)}</b>
   <button className={css.secondary} disabled={data.week===data.current} onClick={()=>move(data.next)}>Next week ›</button>
   <label>Jump to week <input type="date" aria-label="Jump to week" max={data.current===data.week?data.sunday:undefined}
    onChange={e=>{if(e.target.value){const w=mondayOf(new Date(e.target.value+'T12:00Z'));move(w>data.current?data.current:w);}}}/></label>
   {data.week!==data.current&&<button onClick={()=>move('')}>This week</button>}
  </div>
  <section className={css.timeSummary}>
   <small>Time difference on measured tasks</small>
   <strong>{s.netSeconds===null?(s.total?'Result withheld':'No comparisons yet'):difference(s.netSeconds)}</strong>
   <p>{s.reviewed} of {s.total} tasks independently reviewed and accepted · {s.pending} pending · {s.held} held or withdrawn</p>
   {s.reasons.map(r=><div key={r}>{r}</div>)}
  </section>
  {s.reviewed>0&&<section className={css.timeBars} aria-label="Reviewed work comparison">
   <h3>Reviewed tasks only · {s.reviewed}</h3>
   {([['Previous process',s.baseline],['RegPilot',s.elapsed]] as const).map(([label,n])=><div key={label}>
    <p>{label}<b>{duration(n)}</b></p><div><i style={{width:(n/max*100)+'%'}}/></div>
   </div>)}
   <p>Corrections · {s.baselineEdits} previously, {s.edits} with RegPilot</p>
   <p>{s.slower} took longer · {s.extra} needed more corrections</p>
  </section>}
  <p>Only tasks timed from the start count here. Baselines and corrections are reported by people and checked against evidence. These results do not estimate company-wide savings or accuracy.</p>
  <details className={css.record}><summary>How the result is calculated</summary>
   <p>Tasks stay in the London week they started. The clock counts time between start and verified completion, excluding explicit pauses. Waiting counts unless paused. Staff record corrections after completion.</p>
   <p>A different administrator checks that both methods produced equivalent work. The result subtracts total active time from the previous process. A slower task reduces the saving. Any unresolved, rejected or withdrawn comparison or any task with extra corrections holds the headline result.</p>
   <p>To start, open an assigned task before beginning work. Choose “Time this task” and select a previously approved record showing the comparable process, its duration and corrections.</p>
  </details>
  <div className={css.weekNav}>
   <select aria-label="Filter measured tasks" value={filter} onChange={e=>choose(e.target.value)}>
    <option value="all">All measured tasks</option><option value="unresolved">Pending or held</option><option value="approved">Reviewed</option>
   </select>
   <button className={css.secondary} onClick={()=>refresh(t=>t+1)}>Refresh report</button>
   <button className={css.secondary} disabled={!s.total} onClick={()=>download(data)}>Export full week · JSON</button>
  </div>
  {list.map(r=><section className={css.record} key={r.taskId}>
   <small>{outcomeLabels[r.status]} · {r.category}</small>
   <strong>{r.title}</strong>
   <p>{duration(r.baselineSeconds)} baseline · {duration(r.elapsedSeconds)} recorded
    {r.status==='approved'&&<> · <b>{difference(r.baselineSeconds-r.elapsedSeconds)}</b></>}</p>
   {r.edits!==null&&<small>Corrections · {r.baselineEdits} previously · {r.edits} recorded</small>}
   <button className={css.secondary} onClick={()=>open(r)}>Open measured task →</button>
  </section>)}
  {!list.length&&<p>No matching comparisons in this view.</p>}
  <small>As of {new Date(data.asOf).toLocaleString('en-GB',{timeZone:'Europe/London'})} · Report {data.reportHash.slice(0,12)}</small>
 </article>;
}

export function TaskTimer(props:Props&{taskId:string;updated:()=>void;canStart:boolean;requestResponse?:(path:string,init?:RequestInit)=>Promise<Response>}){
 const [revision,reload]=useState(0),[busy,lock]=useState(false),[error,fail]=useState(''),[expanded,expand]=useState(false);
 const live=useRef(false);
 useEffect(()=>{live.current=true;return ()=>{live.current=false;};},[]);
 const value=useData<TimePanel>(props,'&taskId='+encodeURIComponent(props.taskId),revision);
 const data=value?.data,r=data?.session;
 if(value?.error||error)return <p role="alert">{error||value?.error} <button onClick={()=>{fail('');reload(n=>n+1);}}>Refresh timing</button></p>;
 if(!data||data.taskId!==props.taskId||(!r&&(!props.canStart||!data.canStart)))return null;
 async function save(operation:string,field:Record<string,unknown>={}){
  if(busy||!data)return;
  lock(true);fail('');
  try{
   const result=await props.request(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({organizationId:props.org,taskId:props.taskId,operation,...(r?{token:r.token}:{updatedAt:data.updatedAt}),...field})});
   if(result.taskId!==props.taskId||result.organizationId!==props.org)throw Error('Check the saved task before retrying.');
   if(!live.current)return;
   reload(n=>n+1);if(operation==='start')props.updated();
  }catch(e){if(live.current)fail(errorText(e));}finally{if(live.current)lock(false);}
 }
 const terminal=r&&['withdrawn','approved','rejected'].includes(r.status);
 const canRun=r&&data.worker&&!data.complete&&!r.changed&&['running','paused'].includes(r.status);
 return <details className={css.record} open={expanded} onToggle={e=>expand(e.currentTarget.open)}>
  <summary>{r?'Task timing · '+(data.complete&&['running','paused'].includes(r.status)?'Add corrections':outcomeLabels[r.status])+' · '+duration(r.elapsedSeconds):'Time this task'}</summary>
  {!r?<>{!data.options.length?<p>Add an independently approved timing record from an earlier task before starting a comparison.</p>:
   <form className={css.form} onSubmit={e=>{
    e.preventDefault();const f=new FormData(e.currentTarget);
    void save('start',{method:f.get('method'),baselineSeconds:Number(f.get('minutes'))*60+Number(f.get('seconds')),
     baselineEdits:Number(f.get('edits')),fileId:f.get('file'),confirmed:f.has('confirm')});
   }}>
    <p>Optional comparison. The timer starts this task and runs until completion. Pause it for breaks or waiting.</p>
    <label>Previous process and equivalent output<textarea name="method" rows={3} minLength={20} maxLength={600} required/></label>
    <label>Reviewed timing evidence<select name="file" required><option value="">Select a previous record</option>
     {data.options.map(f=><option key={f.id} value={f.id}>{f.filename} · review {f.reviewVersion}</option>)}</select></label>
    {data.limited&&<small>Showing the latest 100 eligible documents.</small>}
    <label>Previous minutes<input type="number" name="minutes" min={0} max={43200} required/></label>
    <label>Additional seconds<input name="seconds" type="number" min={0} max={59} defaultValue={0} required/></label>
    <label>Previous corrections<input name="edits" type="number" min={0} max={10000} required/></label>
    <label className={css.timerConfirm}><input type="checkbox" name="confirm" required/>The earlier record covers the same scope and active working time.</label>
    <button disabled={busy} className={css.primary}>Start timed task</button>
   </form>}</>:<>
    <p>{r.method}</p><p>Previous process · {duration(r.baselineSeconds)} · {r.baselineEdits} corrections</p>
    {r.changed&&<p className={css.caution}>The owner or task changed. This comparison needs review.</p>}
    <div className={css.actions}>
     {canRun&&<button disabled={busy} onClick={()=>void save(r.status==='paused'?'resume':'pause')}>{r.status==='paused'?'Resume timer':'Pause timer'}</button>}
     <button disabled={busy} onClick={()=>reload(n=>n+1)}>Update elapsed time</button>
    </div>
    {r.status==='running'&&!data.complete&&<small>Running on the server. Time shown at last refresh. Pause while waiting for independent review.</small>}
    {r.statement&&<p>{r.edits} corrections · {r.statement}</p>}
    {[r.baseline,...r.proof].map((f,i)=><div className={css.proof} key={f.id}>
     <strong>{i===0?'Baseline':'Completed output'} · {f.filename}</strong>
     {props.requestResponse&&<DocumentReader organizationId={props.org} evidenceId={f.id} request={props.requestResponse}/>}
    </div>)}
    {data.worker&&data.complete&&!r.changed&&!terminal&&r.status!=='review'&&<form className={css.form} onSubmit={e=>{
     e.preventDefault();const f=new FormData(e.currentTarget);void save('submit',{edits:Number(f.get('edits')),statement:f.get('statement'),confirmed:f.has('confirm')});
    }}>
     <label>Corrections with RegPilot<input required type="number" min={0} max={10000} name="edits"/></label>
     <label>Describe the output and any pauses<textarea minLength={20} maxLength={600} name="statement" required/></label>
     <label className={css.timerConfirm}><input type="checkbox" name="confirm" required/>The recorded time covers all working sessions for the same output.</label>
     <button disabled={busy} className={css.primary}>Submit for independent review</button>
    </form>}
    {r.canReview&&<form className={css.form} onSubmit={e=>{
     e.preventDefault();const f=new FormData(e.currentTarget);void save('review',{accept:f.get('decision')==='accept',reason:f.get('reason'),confirmed:f.has('confirm')});
    }}>
     <label>Independent decision<select required name="decision"><option value="">Choose a decision</option><option value="accept">Equivalent work and reliable timing</option><option value="reject">Reject comparison</option></select></label>
     <label>Basis for decision<textarea required minLength={20} maxLength={600} name="reason"/></label>
     <label className={css.timerConfirm}><input type="checkbox" name="confirm" required/>I checked both records, time boundaries, assistance and corrections.</label>
     <button className={css.primary} disabled={busy}>Save independent decision</button>
    </form>}
    {r.reason&&<p>Decision · {r.reason}</p>}
    {!terminal&&(data.worker||data.admin)&&<details><summary>Withdraw comparison</summary>
     <form className={css.form} onSubmit={e=>{e.preventDefault();void save('withdraw',{reason:new FormData(e.currentTarget).get('reason')});}}>
      <label>Why is this comparison unusable?<textarea name="reason" minLength={20} maxLength={600} required/></label>
      <button className={css.secondary} disabled={busy}>Withdraw and retain record</button>
     </form>
    </details>}
   </>}
 </details>;
}
