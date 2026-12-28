'use client';
import {useEffect,useRef,useState} from 'react';
import type {ActionQueue,ActionPreview,Receipt} from '../../../lib/server/action-review';
import {workspaceHref} from '../../../lib/client/workspace-context';
import {DocumentReader} from '../evidence/document-reader';
import type {DailyProps} from './morning';
import css from './desk.module.css';

const endpoint='/api/workspace/desk/actions';
const when=(value:string)=>new Date(value).toLocaleDateString('en-GB',{timeZone:'UTC',dateStyle:'medium'});
const message=(e:unknown)=>e instanceof Error?e.message:'Review unavailable. Please refresh.';
const day=(offset=0)=>new Date(Date.now()+offset*86400000).toISOString().slice(0,10);
type Reference={runId:string;key:string;controlId?:string};
type LinkProps=Pick<DailyProps,'org'|'request'|'requestResponse'>;

export function ActionReview(props:DailyProps){
 const {org,request}=props;
 const [choice,choose]=useState<Reference>(),[tick,refresh]=useState(0),[limit,show]=useState(3);
 const [queue,items]=useState<ActionQueue>(),[plan,preview]=useState<ActionPreview>();
 const [failure,fail]=useState(''),[status,tell]=useState(''),[busy,lock]=useState(false);
 const header=useRef<HTMLHeadingElement>(null);
 const alive=useRef(false);
 useEffect(()=>{alive.current=true;return ()=>{alive.current=false;};},[]);
 useEffect(()=>{
  const ac=new AbortController();
  const params=new URLSearchParams({organizationId:org,...choice});
  preview(undefined);items(undefined);fail('');
  request(endpoint+'?'+params,{signal:ac.signal}).then(data=>{
   if(ac.signal.aborted)return;
   if(data.organizationId!==org)throw Error('Workspace changed. Refresh the Desk.');
   if(choice){
    if(data.impact?.runId!==choice.runId||data.impact?.key!==choice.key||
       (choice.controlId&&choice.controlId!==data.controlId))throw Error('Different proposal returned. Refresh My day.');
    preview(data);
   }else items(data);
  }).catch(e=>{if(!ac.signal.aborted)fail(message(e));});
  return ()=>ac.abort();
 },[org,request,choice,tick]);
 function change(next?:Reference){
  if(busy)return;
  choose(next);preview(undefined);items(undefined);fail('');tell('');refresh(n=>n+1);
  header.current?.focus();
 }
 async function prepare(item:ActionQueue['ready'][number]){
  if(busy)return;
  lock(true);fail('');tell('');
  try{
   const {snapshotId,version,sourceHash,profileVersion}=item;
   const response=await request(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({organizationId:org,prepare:true,snapshotId,sourceHash,version,profileVersion})});
   if(!alive.current)return;
   if(response.organizationId!==org||!response.id)throw Error('Refresh to check whether the analysis was saved.');
   tell('Analysis saved for '+item.title+'. Another administrator can review any matches.');refresh(n=>n+1);
  }catch(e){if(alive.current)fail(message(e));}
  finally{if(alive.current)lock(false);}
 }
 async function decide(input:Record<string,unknown>){
  if(busy||!plan)return;
  lock(true);fail('');
  try{
   const saved=await request(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({organizationId:org,runId:plan.impact.runId,key:plan.impact.key,
     controlId:plan.controlId,planHash:plan.planHash,...input})});
   if(!alive.current)return;
   if(saved.organizationId!==org||(!saved.taskId&&!saved.dismissed))throw Error('Check the workspace for the decision before retrying.');
   if(saved.taskId){props.openTask(saved.taskId);props.updated();}
   else{tell('Dismissal recorded. No task created.');choose(undefined);preview(undefined);refresh(n=>n+1);header.current?.focus();}
  }catch(e){if(alive.current)fail(message(e));}
  finally{if(alive.current)lock(false);}
 }
 return <details className={css.fold}>
  <summary>Suggested tasks <span>{failure?'Couldn’t load suggestions':choice?'Review in progress':queue?queue.items.length+(queue.limited?'+':'')+' to review · '+queue.ready.length+' ready to check':'Checking…'}</span></summary>
  <section className={css.proposals} aria-label="Proposed actions">
  <div className={css.proposalHead}>
   <h3 tabIndex={-1} ref={header}>{choice?'Review proposed action':'Proposed actions'}
    {queue&&<span>{queue.items.length}{queue.limited?'+':''}</span>}</h3>
   <button disabled={busy} onClick={()=>change()}>{choice?'‹ All proposals':'Refresh'}</button>
  </div>
  {status&&<p role="status" className={css.notice}>{status}</p>}
  {!failure&&!queue&&!plan&&<p role="status">{choice?'Checking the procedure and evidence…':'Checking saved analyses…'}</p>}
  {queue&&<>
   {queue.items.slice(0,limit).map(item=><div className={css.proposalRow} key={item.key}>
    <small>{item.changed?'New or reworded passage':'Scope check'} · {item.ai?'Saved AI draft':'Rule match'}</small>
    <strong>{item.themes.join(' · ')}</strong>
    <p>{item.source}</p><p>{item.quote}</p>
    <button className={css.secondary} disabled={busy} onClick={()=>change({runId:item.runId,key:item.key})}>Review action →</button>
   </div>)}
   {queue.items.length>limit&&<button onClick={()=>show(n=>n+5)}>Show more proposals</button>}
   {!queue.items.length&&<p>{!queue.profile?'Set up a business profile to match publications to procedures.':'No pending matches to active controls in these analyses.'}</p>}
   {queue.ready.length>0&&<details className={css.reviewBlock}>
    <summary>Reviewed publications awaiting analysis · {queue.ready.length}</summary>
    <p>Run a local wording check against the business profile. Another administrator reviews any proposed actions.</p>
    {queue.ready.map(item=><div className={css.proof} key={item.snapshotId}><p>{item.title}</p>
     <button disabled={busy} className={css.secondary} onClick={()=>void prepare(item)}>Prepare analysis</button></div>)}
   </details>}
   <footer>{queue.examined} saved analyses checked · {queue.held} held for verification · {queue.own} require another reviewer
    {queue.limited&&<p>Partial list. Up to 20 proposals from the latest 30 analyses. Some excerpts may have reached their limit.</p>}
    <a href={workspaceHref('/team/intelligence',org)}>Open Intelligence ↗</a>
   </footer>
  </>}
  {plan&&<Proposal key={plan.planHash} {...props} plan={plan} busy={busy} decide={decide}
   switchControl={controlId=>change({runId:plan.impact.runId,key:plan.impact.key,controlId})}/>}
  {failure&&<div className={css.error} role="alert">{failure} <button disabled={busy} onClick={()=>change(choice)}>Reload review</button></div>}
 </section></details>;
}

function Proposal({org,plan:p,requestResponse,members,switchControl,busy,decide}:DailyProps&{
 plan:ActionPreview;switchControl:(id:string)=>void;busy:boolean;decide:(input:Record<string,unknown>)=>Promise<void>
}){
 const {impact:a,evidence,interpretation:i}=p;
 const c=a.matches.find(m=>m.id===p.controlId)!;
 const [title,name]=useState(p.draft.title),[action,edit]=useState(p.draft.action),[assigneeId,assign]=useState(p.owner?.id??'');
 const [dueDate,date]=useState(''),[rationale,explain]=useState(''),[confirmed,confirm]=useState(false),[dismiss,decline]=useState(false);
 const [ids,pick]=useState<string[]>([]);
 const canSave=confirmed&&rationale.trim().length>=40&&(dismiss||(
  title.trim().length>=8&&action.trim().length>=30&&!!assigneeId&&dueDate>=day()&&dueDate<=day(366)));
 return <>
  <div className={css.reviewBlock}>
   <small>01 &nbsp; Publication · checked {when(p.checkedAt)}</small>
   <h4>{a.sourceTitle}</h4>
   <blockquote>{a.quote}</blockquote>
   {a.comparison.prior&&a.comparison.state!=='same'&&<p><b>Possible earlier wording</b><br/>{a.comparison.prior.quote}</p>}
   {a.comparison.state==='baseline'&&<p>No verified earlier version for comparison.</p>}
   <details><summary>Read surrounding text</summary><p>{a.before}<mark>{a.quote}</mark>{a.after}</p></details>
   <a href={a.sourceUrl} target="_blank" rel="noreferrer">Check the original publication ↗</a>
   {i&&<div className={css.draftNote}><b>Saved AI interpretation · verify meaning</b>
    <p>{i.subject} · {i.action}</p>
    {[...i.conditions,...i.exceptions,...i.dates].map((x,n)=><p key={n}>“{x.quote}”</p>)}
   </div>}
   {a.warnings.length>0&&<ul className={css.caution}>{a.warnings.map(w=><li key={w}>{w}</li>)}</ul>}
   <details><summary>Applicability and related publications · {a.cross.checked} checked</summary>
    {[...p.reasons,...p.questions].map((v,n)=><p key={n}>{v}</p>)}
    {a.cross.matches.map(m=><div key={m.url}><a href={m.url} target="_blank" rel="noreferrer">{m.title} ↗</a>
     {m.passages.map(b=><p key={b.start}>{b.reasons.length>0&&<b>{b.reasons.join(' · ')}<br/></b>}{b.quote}</p>)}
    </div>)}
    {a.cross.interpretations.map((m,n)=><p key={n}><b>{m.different?'Different instruction':'Related AI draft'} · {m.title}</b><br/>{m.quote}<br/>{m.subject} · {m.action}</p>)}
    <p>{a.cross.withheld} withheld. Comparisons cover saved excerpts only.
     {(a.cross.more||a.cross.limited||a.cross.extraInterpretations)&&' Only a selection is shown.'}</p>
   </details>
  </div>
  <div className={css.reviewBlock}>
   <small>02 &nbsp; Potentially affected procedure</small>
   {a.matches.length>1?<label className={css.controlChoice}>Select a control before editing. Switching resets the draft.
    <select disabled={busy} value={p.controlId} onChange={e=>switchControl(e.target.value)}>
     {a.matches.map(m=><option key={m.id} value={m.id}>{m.title}</option>)}
    </select></label>:<h4>{c.title}</h4>}
   {a.moreControls&&<p>Showing eight matches. Review other controls in Intelligence.</p>}
   <p>{p.theme}{c.terms.length>0?' · Matched words include '+c.terms.join(', '):' · Suggested by the saved analysis'}</p>
   <p><b>How to check</b><br/>{c.testProcedure}</p>
   <p><b>Evidence to look for</b><br/>{p.needed.join(' · ')}</p>
   {c.tasks.length>0&&<details><summary>Recent related work · {c.tasks.length}{c.moreTasks?'+':''}</summary>
    {c.tasks.map(t=><p key={t.id}><a href={workspaceHref('/team/work',org,{taskId:t.id})} target="_blank" rel="noreferrer">{t.title} ↗</a> · {t.status.replaceAll('_',' ').toLowerCase()}</p>)}
   </details>}
  </div>
  <div className={css.reviewBlock}>
   <small>03 &nbsp; Evidence references · {evidence.files.length}</small>
   <p>{evidence.files.length?'Select relevant files to cite in the decision. Prior reviews do not establish completion of new work.':'No eligible file found in the cited procedure or recent tasks. Collect fresh evidence.'}</p>
   {evidence.unverified&&<p className={css.caution}>Some original citations could not be verified. Check the procedure separately.</p>}
   {evidence.files.map(f=><div className={css.proof} key={f.id}>
    <label><input disabled={busy||dismiss} type="checkbox" checked={ids.includes(f.id)} onChange={e=>{
     pick(e.target.checked?[...ids,f.id]:ids.filter(id=>id!==f.id));confirm(false);
    }}/>{f.filename}</label>
    <small>Independently approved · review {f.reviewVersion} · {f.citations.length?'Cited in procedure':'Related task'}</small>
    {f.policies.map(policy=><p key={policy.id}>{policy.title} · published revision {policy.number}{policy.controlled?' · verify effective date':''}</p>)}
    {f.citations.map((r,n)=><blockquote key={n}>{r.location} · {r.quote}</blockquote>)}
    {requestResponse&&<DocumentReader organizationId={org} evidenceId={f.id} request={requestResponse}/>}
   </div>)}
   {(evidence.limited||c.moreTasks)&&<p>Limited to eight approved files from the procedure and up to three recent tasks.</p>}
  </div>
  <form onSubmit={e=>{
   e.preventDefault();
   if(canSave&&!busy)void decide(dismiss?{dismiss:true,confirmed,rationale}:{title,action,assigneeId,dueDate,rationale,confirmed,evidenceIds:ids});
  }}>
   <fieldset disabled={busy} className={css.form}>
    <legend>04 &nbsp; Decision</legend>
    <label>Outcome<select value={dismiss?'dismiss':'assign'} onChange={e=>{decline(e.target.value==='dismiss');confirm(false);}}>
     <option value="assign">Approve and assign a follow-up</option><option value="dismiss">Dismiss this passage without a task</option>
    </select></label>
    {!dismiss&&<>
     <label>Task title<input value={title} required maxLength={160} onChange={e=>{name(e.target.value);confirm(false);}}/></label>
     <label>Proposed action<textarea value={action} required rows={6} maxLength={500} onChange={e=>{edit(e.target.value);confirm(false);}}/></label>
     <label>Assign to<select required value={assigneeId} onChange={e=>{assign(e.target.value);confirm(false);}}>
      <option value="">Choose a team member</option>
      {p.owner&&!members.some(m=>m.user.id===p.owner?.id)&&<option value={p.owner.id}>{p.owner.email}</option>}
      {members.map(m=><option key={m.user.id} value={m.user.id}>{m.user.email}</option>)}
     </select></label>
     <small>{p.owner?'Suggested because '+p.owner.email+' owns the selected control.':'The control owner is unavailable. Choose an eligible team member.'}</small>
     <label>Internal target date<input type="date" required min={day()} max={day(366)} value={dueDate} onChange={e=>{date(e.target.value);confirm(false);}}/></label>
     <small>Verify legal deadlines separately. {ids.length} evidence references selected.</small>
    </>}
    <label>{dismiss?'Why should this passage be dismissed?':'Why does this action apply to the selected procedure?'}
     <textarea required rows={3} minLength={40} maxLength={800} value={rationale} onChange={e=>{explain(e.target.value);confirm(false);}}/>
    </label>
    <small>{rationale.trim().length} of 800 characters · minimum 40</small>
    <label className={css.verify}><input type="checkbox" checked={confirmed} onChange={e=>confirm(e.target.checked)}/>
     {dismiss?'I checked scope and exceptions and want to dismiss this passage across the current analyses.':'I checked the source, scope, exceptions, owner and evidence. Create one open task.'}
    </label>
    <button className={css.primary} disabled={!canSave||busy}>{busy?'Recording decision…':dismiss?'Record dismissal':'Approve and create task'}</button>
   </fieldset>
  </form>
 </>;
}

export function ActionReceipt({org,taskId,request,requestResponse}:LinkProps&{taskId:string}){
 const [receipt,set]=useState<Receipt>(),[error,fail]=useState(''),[tick,refresh]=useState(0);
 useEffect(()=>{
  const ac=new AbortController();
  request(endpoint+'?'+new URLSearchParams({organizationId:org,taskId}),{signal:ac.signal}).then((data:Receipt)=>{
   if(data.organizationId!==org||data.taskId!==taskId)throw Error('Task changed. Refresh the Desk.');
   if(!ac.signal.aborted)set(data);
  }).catch(e=>{if(!ac.signal.aborted)fail(message(e));});
  return ()=>ac.abort();
 },[org,taskId,request,tick]);
 if(error)return <p role="alert">Decision unavailable. <button onClick={()=>{fail('');refresh(n=>n+1);}}>Retry</button></p>;
 if(!receipt)return null;
 const r=receipt.record;
 return <details className={css.record}><summary>Review decision{r?' · '+r.files.length+' references':''}</summary>
  <p>{receipt.rationale}</p>
  {r&&<>
   <p>{when(r.approvedAt)} · {r.controlTitle||'Control unavailable'} · version {r.controlVersion}</p>
   {r.changed&&<p className={css.caution}>The original control has changed or is unavailable.</p>}
   <p>Approved action · {r.action}</p>
   <small>Source {r.sourceHash.slice(0,12)} · Decision {r.planHash.slice(0,12)} · Original target {when(r.dueDate)}</small>
   {r.files.map(f=><div className={css.proof} key={f.id}><b>{f.filename||'Reference changed or unavailable'}</b>
    <small>Review {f.reviewVersion} · SHA-256 {f.sha256.slice(0,16)}…</small>
    {f.filename&&requestResponse&&<DocumentReader organizationId={org} evidenceId={f.id} request={requestResponse}/>}
   </div>)}
  </>}
 </details>;
}
