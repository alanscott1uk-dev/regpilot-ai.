'use client';
import {useEffect,useRef,useState} from 'react';
import {workspaceHref} from '../../../lib/client/workspace-context';
import {OutlookSelection,type OutlookControls} from './outlook-selection';
import {readOffice} from '../../../lib/client/desk-graph';
import {type MicrosoftSetup,type OfficeItem,type OfficeView,taskCalendar,chatDraft} from '../../../lib/desk-microsoft';
import {workspaceConnectionFilters} from '../../../lib/connectors/health-filters';
import type {ConnectorHealthItem} from '../../../lib/connectors/health-dashboard.mjs';
import {pairedReview,type DeskTrial} from '../../../lib/desk-trials';
import {FollowUpRecovery} from './follow-up-recovery';
import css from './desk.module.css';

export type Service='office'|'monitor'|'report';
type Props=OutlookControls&{manualTask:()=>void;org:string;request:(path:string,init?:RequestInit)=>Promise<any>;admin:boolean;writable:boolean;
 counts:Record<string,number|undefined>;useItem:(item:OfficeItem)=>void;openFolder:(f:'review'|'gaps'|'horizon'|'sources'|'overdue')=>void};
type Office={office:MicrosoftSetup|null};
type Health={items:ConnectorHealthItem[];countsByFilter:Record<string,number>;configured:number;page:number;pages:number;matched:number};
type Trials={deployedRelease:string|null;limited:boolean;trials:DeskTrial[]};
const reason=(e:unknown)=>e instanceof Error?e.message:'Workspace service unavailable.';
function useDeskData<T>({request,org}:Props,path:string,refresh=0){
 const endpoint=path+(path.includes('?')?'&':'?')+'organizationId='+encodeURIComponent(org);
 const key=endpoint+':'+refresh;
 const [value,set]=useState<{key:string;result?:T;error?:string}>();
 useEffect(()=>{
  const cancel=new AbortController();
  request(endpoint,{signal:cancel.signal}).then(r=>{
   if(!r||r.organizationId!==org)throw Error('The workspace changed. Refresh the desk.');
   if(!cancel.signal.aborted)set({key,result:r});
  }).catch(e=>{if(!cancel.signal.aborted)set({key,error:reason(e)});});
  return ()=>cancel.abort();
 },[request,org,endpoint,key]);
 return value?.key===key?value:undefined;
}
function Loading({error}:{error?:string}){return error?<p role="alert">{error}</p>:<p role="status">Checking workspace records…</p>;}
function OfficePanel(props:Props){
 const result=useDeskData<Office>(props,'/api/workspace/desk');
 const config=result?.result?.office;
 const [flags,showFlags]=useState(false),[more,hasMore]=useState(false);
 const cancel=useRef<AbortController|null>(null);
 const [items,set]=useState<OfficeItem[]>([]),[pending,wait]=useState(false),[note,tell]=useState(''),[q,search]=useState('');
 useEffect(()=>()=>cancel.current?.abort(),[]);
 async function load(kind:OfficeView){
  if(!config||pending)return;
  const controller=new AbortController();cancel.current=controller;wait(true);showFlags(false);set([]);tell('');search('');
  try{
   const {items:rows,more}=await readOffice(config,kind,controller.signal);
   if(controller.signal.aborted)return;
   set(rows);hasMore(more);
   if(kind==='flagged'){
    showFlags(rows.length>0);
    if(!rows.length)tell(more?'No usable flags on this page. Check Outlook for more.':'No active flags found. Flag an email in your Outlook inbox and check again.');
    return;
   }
   tell(rows.length?'Showing up to 25 items. Times are UTC.':'No matching items in this view.');
  }catch(e){if(!controller.signal.aborted)tell(reason(e));}
  finally{if(!controller.signal.aborted)wait(false);}
 }
 if(flags)return <section className={css.letter}><OutlookSelection {...props} items={items} more={more} clear={()=>{showFlags(false);set([]);tell('');}}/></section>;
 return <section className={css.letter}><h2>Microsoft 365</h2>
 <p>Choose a source and sign in to read its latest items. Only tasks you confirm are saved to this workspace. Message bodies and attachments stay in Microsoft.</p>
 {!result?.result?<Loading error={result?.error}/>:!config?<div className={css.guidance}>
 <strong>Outlook isn’t connected to this workspace yet.</strong>
 <p>Ask your administrator to connect Microsoft 365. You can still add a task using a short description. Leave out private email details.</p>
 {props.writable&&<button className={css.secondary} onClick={props.manualTask}>Enter a task by hand</button>}
 <p>Calendar downloads and Teams drafts are available on individual tasks.</p></div>:
 <><div className={css.actions}>
  {props.writable&&<button className={css.primary} disabled={pending} onClick={()=>load('flagged')}>Flagged emails → tasks</button>}
  <button disabled={pending} onClick={()=>load('mail')}>Outlook inbox</button>
  <button disabled={pending} onClick={()=>load('events')}>Next 14 days</button>
  {config.drive&&config.host&&<button disabled={pending} onClick={()=>load('files')}>SharePoint files</button>}
  {items.length>0&&<button onClick={()=>{set([]);tell('');search('');}}>Clear list</button>}
 </div><p role="status">{pending?'Waiting for Microsoft…':note}</p>
 {items.length>0&&<input className={css.find} type="search" value={q} onChange={e=>search(e.target.value)} placeholder="Filter by subject or filename" aria-label="Search loaded items"/>}
 {items.filter(i=>i.name.toLowerCase().includes(q.trim().toLowerCase())).map(i=><section key={i.key} className={css.record}>
  <strong>{i.name}</strong><small>{i.date}</small>
  <div className={css.actions}>{i.url&&<a href={i.url} target="_blank" rel="noreferrer">Open original ↗</a>}
  <button disabled={!props.writable} onClick={()=>props.useItem(i)}>Prepare task</button></div>
 </section>)}</>}
 <a href={workspaceHref('/team/quality#outlook-import',props.org)}>Open the Outlook quality case importer ↗</a>
 </section>;
}
function MonitorPanel(props:Props){
 const [filter,choose]=useState('all'),[page,go]=useState(1),[tick,reload]=useState(0),[busy,lock]=useState(false),[note,tell]=useState('');
 const result=useDeskData<Health>(props,'/api/workspace/connectors/health?filter='+filter+'&page='+page,tick);
 const data=result?.result;
 useEffect(()=>{const timer=setInterval(()=>{if(!document.hidden&&!busy)reload(x=>x+1);},60000);return ()=>clearInterval(timer);},[busy]);
 async function schedule(item:ConnectorHealthItem){
  if(busy||!item.version)return;
  lock(true);tell('');
  try{await props.request('/api/workspace/connectors/'+item.id,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'COLLECT',version:item.version,organizationId:props.org})});
   tell('Collection requested. Wait for a new reading before relying on it.');reload(x=>x+1);
  }catch(e){tell(reason(e));}finally{lock(false);}
 }
 return <section className={css.letter}><h2>Control monitoring</h2>
  {props.admin&&<FollowUpRecovery key={props.org} org={props.org} request={props.request} openTasks={()=>props.openFolder('sources')}/>}
 <p>Latest connector readings and follow-ups. This view refreshes every minute while visible.</p>
 <div className={css.actions}><button onClick={()=>props.openFolder('sources')}>Open follow-ups</button>
 <a href={workspaceHref('/team/operations?view=connections',props.org)}>Manage schedules ↗</a></div>
 <select className={css.find} aria-label="Filter monitored connections" value={filter} onChange={e=>{choose(e.target.value);go(1);tell('');}}>
 {workspaceConnectionFilters.map(f=><option value={f.value} key={f.value}>{f.label}{data?' · '+data.countsByFilter[f.value]:''}</option>)}</select>
 {note&&<p role="status">{note}</p>}
 {!data?<Loading error={result?.error}/>:<>
 <p>{data.matched} of {data.configured} connections. Counts can overlap.</p>
 {data.items.map(item=><section key={item.id} className={css.record}>
  <small>{item.provider} · {item.status} · {item.intervalHours}h</small><strong>{item.target}</strong>
  <p>{item.reason}</p>
  {item.lastSuccessAt&&<small>Last success · {new Date(item.lastSuccessAt).toLocaleString('en-GB')}</small>}
  {item.controls.map(c=><p key={c.id}>{c.title}</p>)}
  {item.findings.filter(f=>f.status!=='PASS').map(f=><p key={f.id}><b>{f.status} · {f.label}</b><br/>{f.observed}<br/>{f.nextStep}</p>)}
  {item.openTasks.map(t=><p key={t.id}><a href={workspaceHref('/team/work',props.org,{taskId:t.id})}>{t.title} ↗</a> · {t.ownerName}</p>)}
  {props.admin&&item.version&&<button className={css.secondary} disabled={busy} onClick={()=>schedule(item)}>Request fresh reading</button>}
 </section>)}
 <div className={css.pages}><button disabled={page<=1} onClick={()=>go(data.page-1)}>Previous</button>{data.page} / {data.pages}<button disabled={data.page>=data.pages} onClick={()=>go(data.page+1)}>Next</button></div>
 </>}
 </section>;
}
function ReportPanel(props:Props){
 const result=useDeskData<Trials>(props,'/api/workspace/trials');
 const data=result?.result;
 const summary=data&&pairedReview(data.trials,data.deployedRelease,data.limited);
 const headings={overdue:'Overdue tasks',gaps:'Evidence gaps',horizon:'Horizon reviews',review:'Independent reviews',sources:'Source follow-ups'} as const;
 return <section className={css.letter}><h2>Daily report</h2>
 <p>{new Date().toLocaleDateString('en-GB',{dateStyle:'long'})} · {props.counts.open??'…'} open tasks. A task can appear in multiple queues.</p>
 {(Object.keys(headings) as Array<keyof typeof headings>).map(k=><button key={k} className={css.metric} onClick={()=>props.openFolder(k)}>{headings[k]}<strong>{props.counts[k]??'…'}</strong></button>)}
 <div className={css.actions}><a href={workspaceHref('/team/briefing',props.org)}>Full briefing ↗</a><a href={workspaceHref('/team/trials',props.org)}>Run a timed comparison ↗</a></div>
 <h3>Independent comparisons</h3>
 <p>Current release · external protected pilots only. Each person’s first attempt counts per comparator, market and task set. Non-admins see their own runs.</p>
 {!summary?<Loading error={result?.error}/>:summary.withheld?<p>{summary.withheld}</p>:<>
 <small>{summary.excluded} outside scope · {data?.deployedRelease?.slice(0,8)}</small>
 {!summary.groups.length&&<p>No eligible comparisons yet.</p>}
 {summary.groups.map(g=><section className={css.record} key={g.label}>
 <strong>{g.label}</strong>
 <p>{g.clean}/{g.participants} completed all steps without help or unsupported statements. {g.pending} unverified. {g.repeat} repeat attempts excluded.</p>
 <p>{g.jointWins} finished faster with fewer corrections.</p>
 {g.speedRatio!==null&&<p>Median time ratio · {g.speedRatio.toFixed(3)}× (comparison time divided by RegPilot time). {g.halfTime} of {g.participants} took half the time or less with no extra corrections. These pilot results cannot establish accuracy.</p>}
 {g.secondsSaved===null?<small>Medians require at least three participants, one comparison method and qualifying first attempts from everyone.</small>:<p>Median saving · {g.secondsSaved} seconds · {g.editsSaved} corrections. Negative values mean RegPilot took longer or required more edits.</p>}
 </section>)}</>}
 </section>;
}
export function DeskService({service,...props}:Props&{service:Service}){
 return service==='office'?<OfficePanel {...props}/>:service==='monitor'?<MonitorPanel {...props}/>:<ReportPanel {...props}/>;
}
export function TaskTools({org,task}:{org:string;task:{id:string;updatedAt:string;dueDate:string;title:string;assignee?:{email:string}|null}}){
 const [copied,tell]=useState('');
 function link(){return new URL(workspaceHref('/team/work',org,{taskId:task.id}),location.origin).href;}
 function calendar(){
  const data=taskCalendar(task,link()),uri=URL.createObjectURL(new Blob([data],{type:'text/calendar;charset=utf-8'}));
  const a=document.createElement('a');a.href=uri;a.download='RegPilot-'+task.id.slice(0,8)+'.ics';a.click();setTimeout(()=>URL.revokeObjectURL(uri),3000);
 }
 function teams(){
  const url=chatDraft(task.assignee?.email||'',link());
  if(url)window.open(url,'_blank','noopener,noreferrer');else tell('Assign a member with a work email first.');
 }
 return <details><summary>Calendar and Teams</summary>
 <p>The calendar file contains the title and task link. A Teams draft opens with the assigned member and the task link for you to review.</p>
 <div className={css.actions}><button onClick={calendar}>Save to calendar</button><button disabled={!task.assignee?.email} onClick={teams}>Draft in Teams</button></div>
 {copied&&<small>{copied}</small>}</details>;
}
