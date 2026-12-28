'use client';
import {useEffect,useState} from 'react';
import {chatDraft} from '../../../lib/desk-microsoft';
import {workspaceHref} from '../../../lib/client/workspace-context';
import type {workTask} from '../../../lib/server/work-hub-service';
import css from './desk.module.css';

type Result=NonNullable<Awaited<ReturnType<typeof workTask>>['monitor']>;
type Props={taskId:string;recipients:string[];result:Result;org:string;admin:boolean;busy:boolean;openMonitor:()=>void;
 begin:()=>boolean;end:()=>void;request:(path:string,init:RequestInit)=>Promise<unknown>};
const stamp=(iso:string)=>new Date(iso).toLocaleString('en-GB',{
 day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',second:'2-digit',timeZone:'UTC'
})+' UTC';

export function MonitorGuide({result,org,taskId,recipients,admin,busy,begin,end,request,openMonitor}:Props){
 const {request:action,state,title,message,findings,capturedAt,expiresAt,failed,unknown,total}=result;
 const [queued,queue]=useState(false),[error,fail]=useState(''),[now,tick]=useState(Date.now);
 const [recipient,choose]=useState('');
 function draft(){
  if(!canAsk||!recipients.includes(recipient))return;
  const task=new URL(workspaceHref('/team/desk',org,{taskId}),location.origin);
  const url=chatDraft(recipient,task.href,'recheck');
  if(url)window.open(url,'_blank','noopener,noreferrer');
  else fail('Choose a single administrator with a valid work email.');
 }
 const retryAt=action?Date.parse(action.after):0;
 const expiry=expiresAt?Date.parse(expiresAt):0;
 useEffect(()=>{
  const timer=setInterval(()=>tick(Date.now()),5000);
  return ()=>clearInterval(timer);
 },[]);
 const expired=!!expiry&&expiry<=now;
 const passed=state==='PASS'&&!expired&&!queued;
 const pending=state==='PENDING'||queued;
 const canAsk=recipients.length>0&&!admin&&!passed&&!pending;
 const soon=passed&&expiry-now<=3600000;
 async function recheck(){
  if(!action||queued||!begin())return;
  fail('');
  try{
   await request('/api/workspace/connectors/'+action.id,{method:'PATCH',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({organizationId:org,version:action.version,action:'COLLECT'})});
   queue(true);
  }catch{
   fail('Couldn’t confirm the request. Check the connection and its next collection time before trying again.');
  }finally{end();}
 }
 return <section aria-label="Latest control check" className={css.controlCheck} data-state={passed?'good':pending?'waiting':'attention'}>
  <div className={css.controlHeading}>
   <strong>{queued?'Check requested':expired&&state==='PASS'?'A fresh reading is needed':title}</strong>
   {!!total&&['PASS','FAIL','UNKNOWN'].includes(state)&&<span>{total-failed-unknown} of {total} passed</span>}
  </div>
  <p role="status">{queued?'Waiting for a new reading. The previous result stays on file.':
   expired&&state==='PASS'?'The last reading expired while this task was open. Check again before finishing.':message}</p>
  {!!findings.length&&<ul>{findings.map((f,i)=><li key={i}>
   <b>{f.status==='FAIL'?'Failed':'Missing'} · {f.label}</b>
   <div>{f.nextStep}</div>
  </li>)}</ul>}
  {failed+unknown>findings.length&&<p>{failed+unknown-findings.length} more to review in control monitoring.</p>}
  {capturedAt&&<small>Read {stamp(capturedAt)}
   {expiresAt&&<> · {expired?'Expired':'Expires by'} {stamp(expiresAt)}</>}
  </small>}
  {soon&&<p><b>Less than an hour left.</b> A new reading will be needed after that.</p>}
  {canAsk&&<details className={css.askAdmin}>
   <summary>Ask an administrator in Teams</summary>
   <p>Choose one person. Teams will open a draft with the task link. The findings and files stay in RegPilot.</p>
   <label>Administrator<select value={recipient} onChange={event=>choose(event.target.value)}>
    <option value="">Choose a person</option>
    {recipients.map(email=><option key={email} value={email}>{email}</option>)}
   </select></label>
   <button className={css.secondary} type="button" disabled={busy||!recipients.includes(recipient)} onClick={draft}>Open Teams draft</button>
  </details>}
  {error&&<p role="alert">{error}</p>}
  {!admin&&action===null&&['FAIL','MISSING','UNKNOWN','STALE','UNVERIFIED'].includes(state)&&
    <p>An administrator can request a new check, or you can wait for the scheduled one.</p>}
  <div className={css.controlButtons}>
   {action&&!queued&&<button type="button" className={passed?css.secondary:css.primary} disabled={busy||now<retryAt}
    onClick={recheck}>{now<retryAt?'Check again after '+stamp(action.after):'Check again'}</button>}
   <button type="button" className={css.secondary} disabled={busy} onClick={openMonitor}>Control monitoring →</button>
  </div>
 </section>;
}
