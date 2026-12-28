'use client';
import {useEffect,useRef,useState} from 'react';
import {shiftDay} from '../../../lib/desk-guide';
import type {OfficeItem} from '../../../lib/desk-microsoft';
import {workUuid} from '../../../lib/work-hub.mjs';
import css from './desk.module.css';

const calendarDay=(day:string)=>new Date(day+'T00:00:00Z').toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'});
type Result={id:string;title:string;reused:boolean};
export type OutlookControls={
 actorId:string;members:{user:{id:string;email:string}}[];openTask:(id:string)=>void;
 begin:()=>boolean;end:()=>void;updated:()=>void;workspaceName:string;
};
type Props=OutlookControls&{
 items:OfficeItem[];org:string;writable:boolean;clear:()=>void;more:boolean;
 request:(path:string,init:RequestInit)=>Promise<any>;
};

export function OutlookSelection({org,workspaceName,items,more,actorId,members,writable,request,clear,openTask,begin,end,updated}:Props){
 const [drafts,setDrafts]=useState(()=>items.map(i=>({officeKey:i.key,title:i.name,dueDate:i.flagDate||'',selected:false})));
 const [owner,assign]=useState(actorId),[review,showReview]=useState(false);
 const [saving,wait]=useState(false),[error,fail]=useState(''),[results,showResults]=useState<Result[]>();
 const heading=useRef<HTMLHeadingElement>(null);
 const chosen=drafts.filter(d=>d.selected);
 const today=new Date().toISOString().slice(0,10);
 const missing=chosen.filter(d=>!d.dueDate).length;
 const assignee=owner===actorId?'Me':members.find(m=>m.user.id===owner)?.user.email;
 useEffect(()=>{heading.current?.focus();},[review,results,error]);
 function change(index:number,patch:Partial<typeof drafts[number]>){
  setDrafts(rows=>rows.map((d,i)=>i===index?{...d,...patch}:d));
 }
 async function save(){
  if(!review||!writable||!assignee||!chosen.length||missing||saving||!begin())return;
  wait(true);fail('');
  try{
   const response=await request('/api/workspace/work',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({operation:'outlook',organizationId:org,assigneeId:owner,
     items:chosen.map(({officeKey,title,dueDate})=>({officeKey,title:title.trim(),dueDate}))})});
   if(response?.organizationId!==org||!Array.isArray(response.items)||response.items.length!==chosen.length||
    !response.items.every((t:Result)=>workUuid(t?.id)&&typeof t.title==='string'&&typeof t.reused==='boolean'))
     throw Error('The workspace did not confirm this selection.');
   showResults(response.items);updated();
  }catch(e){
   fail((e instanceof Error?e.message:'We couldn’t confirm this save.')+' You can retry the same selection. Existing tasks will be kept.');
  }finally{wait(false);end();}
 }
 if(results){
  const added=results.filter(t=>!t.reused).length;
  return <section>
   <h3 ref={heading} tabIndex={-1}>Tasks in {workspaceName}</h3>
   <p className={css.notice} role="status">{added} created · {results.length-added} already saved. Outlook flags are unchanged.</p>
   {results.map(t=><div className={css.mailResult} key={t.id}><div><small>{t.reused?'Original kept':'New task'}</small><strong>{t.title}</strong></div>
    <button type="button" className={css.secondary} aria-label={'Open task '+t.title} onClick={()=>openTask(t.id)}>Open →</button></div>)}
   <button className={css.secondary} onClick={clear}>Back to Microsoft 365</button>
  </section>;
 }
 return <section aria-label="Outlook tasks">
  <h3 ref={heading} tabIndex={-1}>{review?'Review before sharing':'Flagged emails'}</h3>
  {error&&<p role="alert" className={css.error}>{error}</p>}
  {review?<div>
   <p>New tasks will be visible to <b>{workspaceName}</b>. Assigned to <b>{assignee||'Unavailable'}</b>. We’ll keep existing tasks as they are.</p>
   {chosen.map(d=><div className={css.mailResult} key={d.officeKey}><strong>{d.title.trim()}</strong><time dateTime={d.dueDate}>{calendarDay(d.dueDate)}</time></div>)}
   <div className={css.actions}>
    <button type="button" disabled={saving||!writable||!assignee} className={css.primary} onClick={save}>{saving?'Saving…':'Save '+chosen.length+(chosen.length===1?' task':' tasks')}</button>
    <button type="button" disabled={saving} onClick={()=>{fail('');showReview(false);}}>Edit selection</button>
   </div>
  </div>:<form onSubmit={e=>{e.preventDefault();if(chosen.length&&!missing&&writable&&assignee)showReview(true);}}>
   <p>Choose emails to turn into tasks. Edit anything private before sharing. Dates from Outlook are suggestions for your team.</p>
   {more&&<p className={css.guidance}>Only the first page of flagged inbox messages is shown. More are available in Outlook.</p>}
   <div className={css.actions}>
    <button type="button" onClick={()=>setDrafts(drafts.map(d=>({...d,selected:chosen.length!==drafts.length})))}>
     {chosen.length===drafts.length?'Deselect all':'Select all '+drafts.length}</button>
    <button type="button" onClick={clear}>Cancel</button>
   </div>
   {drafts.map((draft,i)=><div className={css.mailRow} data-picked={draft.selected} key={draft.officeKey}>
    <label><input type="checkbox" checked={draft.selected} onChange={e=>change(i,{selected:e.target.checked})}/>
     <span>{items[i].name}</span></label>
    <div className={css.mailMeta}>{items[i].date&&<span>{items[i].date} UTC</span>}
     {items[i].url&&<a href={items[i].url} target="_blank" rel="noreferrer">Open in Outlook ↗</a>}</div>
    {draft.selected&&<div className={css.mailFields}>
     <label>Task title<input className={css.find} maxLength={160} required pattern=".*\S.*" value={draft.title} onChange={e=>change(i,{title:e.target.value})}/></label>
     <label>Due date<input className={css.find} type="date" min="2000-01-01" max="2100-12-31" required value={draft.dueDate} onChange={e=>change(i,{dueDate:e.target.value})}/>{draft.dueDate&&<small>{calendarDay(draft.dueDate)}</small>}</label>
    </div>}
   </div>)}
   {!!chosen.length&&<div className={css.form}>
    <label>Assign selected tasks to<select value={owner} onChange={e=>assign(e.target.value)} required>
     <option value={actorId}>Me</option>
     {members.filter(m=>m.user.id!==actorId).map(({user})=><option key={user.id} value={user.id}>{user.email}</option>)}
    </select></label>
    {!!missing&&<><b>Fill {missing} missing {missing===1?'date':'dates'}</b>
     <div className={css.quick}>{['Today','Tomorrow','In a week'].map((label,i)=>
      <button type="button" key={label} onClick={()=>setDrafts(drafts.map(d=>d.selected&&!d.dueDate?{...d,dueDate:shiftDay(today,[0,1,7][i])}:d))}>{label}</button>)}</div></>}
   </div>}
   <div className={css.actions}><button className={css.primary} disabled={!chosen.length||!writable||!assignee}>Review selected ({chosen.length})</button></div>
  </form>}
 </section>;
}
