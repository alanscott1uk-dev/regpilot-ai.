'use client';
import {useEffect,useRef,useState} from 'react';
import {workspaceHref} from '../../../lib/client/workspace-context';
import type {automationRecovery} from '../../../lib/server/automation-recovery';
import css from './desk.module.css';

type Report=Awaited<ReturnType<typeof automationRecovery>>;
type Item=Report['items'][number];
type Props={org:string;request:(url:string,init?:RequestInit)=>Promise<any>;openTasks:()=>void};
const endpoint='/api/workspace/automations';
const stamp=(text:string)=>new Date(text).toLocaleString('en-GB',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',timeZone:'UTC'})+' UTC';

export function FollowUpRecovery({org,request,openTasks}:Props){
 const [report,set]=useState<Report>(),[failure,fail]=useState(false),[page,go]=useState(1),[tick,refresh]=useState(0);
 const [choice,choose]=useState<Item>(),[busy,lock]=useState(false),[note,tell]=useState('');
 const posting=useRef(false);
 const [expanded,show]=useState(false);
 const reload=()=>refresh(t=>t+1);
 useEffect(()=>{
  if(busy||choice)return;
  const ac=new AbortController();
  const url=endpoint+'?'+new URLSearchParams({organizationId:org,view:'recovery',page:String(page)});
  async function load(){
   try{
    const next:Report=await request(url,{signal:AbortSignal.any([ac.signal,AbortSignal.timeout(12000)])});
    if(!next||next.organizationId!==org)throw Error();
    if(ac.signal.aborted)return;
    set(next);fail(false);
   }catch{
    if(!ac.signal.aborted){set(undefined);fail(true);}
   }
  }
  void load();
  const check=()=>{if(!document.hidden)refresh(t=>t+1);};
  const timer=setInterval(check,60000);
  window.addEventListener('focus',check);
  document.addEventListener('visibilitychange',check);
  return ()=>{
   ac.abort();clearInterval(timer);
   window.removeEventListener('focus',check);
   document.removeEventListener('visibilitychange',check);
  };
 },[org,request,page,tick,busy,choice]);
 async function retry(item:Item){
  if(!item.canRetry||posting.current)return;
  posting.current=true;lock(true);tell('');
  try{
   const result=await request(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({organizationId:org,id:item.id,version:item.version}),signal:AbortSignal.timeout(15000)});
   if(result?.id!==item.id||result.state!=='PENDING')throw Error();
   tell('Retry requested. Check the latest status below.');
  }catch{
   tell('Couldn’t confirm the retry. Check the latest status before trying again.');
  }finally{
   posting.current=false;lock(false);choose(undefined);set(undefined);reload();
  }
 }
 if(!report&&!failure&&!note)return null;
 if(report&&!report.total&&!report.recent.length&&!note)return null;
 return <section className={css.recover} aria-label="Follow-up recovery">
  {failure?<div role="alert">Couldn’t check delayed follow-ups. <button className={css.secondary} onClick={reload}>Try again</button></div>:
   report&&<div className={css.recoverTop}>
    <div><strong>{report.total?report.total===1?'1 follow-up needs attention':report.total+' follow-ups need attention':'Recent follow-up retries'}</strong>
     <p>{report.total?'A connected check may be missing from the task list.':'Check the result of the latest retry.'}</p>
    </div>
    <button className={css.secondary} aria-expanded={expanded} disabled={busy} onClick={()=>{show(!expanded);choose(undefined);}}>
     {expanded?'Hide details':'Review follow-ups'}</button>
   </div>}
  {note&&<p role="status">{note}</p>}
  {expanded&&report&&<>
   {report.items.map(item=><div className={css.recoverRow} key={item.id}>
    <div><small>{item.status} · Created {stamp(item.createdAt)} · {item.attempts} {item.attempts===1?'attempt':'attempts'}</small>
     <h3>{item.title}</h3><p>{item.reason}</p>
    </div>
    {choice?.id===item.id?<div className={css.recoverConfirm}>
     <p>Queue this follow-up again? The worker will use the saved reading. It can create or update a task. It won’t approve evidence or close the task.</p>
     <button className={css.primary} disabled={busy} onClick={()=>void retry(choice)}>{busy?'Requesting…':'Confirm retry'}</button>
     <button className={css.secondary} disabled={busy} onClick={()=>choose(undefined)}>Cancel</button>
    </div>:item.canRetry?<button disabled={!!choice||busy} className={css.primary} onClick={()=>{tell('');choose(item);}}>Retry follow-up</button>:
     <a href={workspaceHref('/team/operations?view=connections',org)}>Review connections →</a>}
   </div>)}
   {report.pages>1&&<div className={css.pages}>
    <button disabled={!!choice||report.page<=1} onClick={()=>go(report.page-1)}>Previous</button>
    <span>{report.page} / {report.pages}</span>
    <button disabled={!!choice||report.page>=report.pages} onClick={()=>go(report.page+1)}>Next</button>
   </div>}
   {!!report.recent.length&&<div className={css.recoverRow}>
    <h3>{report.moreRecent?'Latest five retries':'Retry status'}</h3>
    {report.recent.map(item=><p key={item.id}><b>{item.status}</b> · {item.title} · {stamp(item.updatedAt)}</p>)}
    <small>Finished retries stay here for 24 hours. A processed follow-up can still need a person to resolve it.</small>
   </div>}
   <div className={css.recoverActions}>
    <button disabled={!!choice} className={css.secondary} onClick={reload}>Refresh status</button>
    <button disabled={!!choice} className={css.secondary} onClick={openTasks}>Open control tasks →</button>
   </div>
  </>}
 </section>;
}
