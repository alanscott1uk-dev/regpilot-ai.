'use client';
import {useCallback,useEffect,useRef,useState} from 'react';
import {workspaceHref} from '../../../lib/client/workspace-context';
import {calendarDays,flagList,folders,researchLinks,shiftMonth,type Folder} from '../../../lib/work-desk';
import {safeWorkSource,workUuid} from '../../../lib/work-hub.mjs';
import type {workInbox,workTask,planWork} from '../../../lib/server/work-hub-service';
import {DocumentReader} from '../evidence/document-reader';
import {CompletionPanel} from '../work/completion-panel';
import {TaskProgress} from '../work/task-progress';
import {searchTools,toolGroups} from '../../components/workspace-tools';
import {ActionReceipt} from './action-review';
import {TaskTimer,WeeklyPanel} from './weekly';
import {findActions,guideStep,shiftDay,dueLabel} from '../../../lib/desk-guide';
import {MonitorGuide} from './monitor-guide';
import {ReviewWatch} from './review-watch';
import {Morning} from './morning';
import {DeskService,TaskTools,type Service} from './services';
import type {OfficeItem} from '../../../lib/desk-microsoft';
import css from './desk.module.css';

type Serial<T>=T extends Date?string:T extends Array<infer U>?Serial<U>[]:T extends object?{[K in keyof T]:Serial<T[K]>}:T;
type Inbox=Serial<Awaited<ReturnType<typeof workInbox>>>;
type Detail=Serial<Awaited<ReturnType<typeof workTask>>>;
type Plan=Serial<Awaited<ReturnType<typeof planWork>>>;
type Props={startWithDay?:boolean;org:string;user:string;orgs:{id:string;name:string;role:string}[];switchOrg:(id:string)=>void;
 requestResponse?:(path:string,options?:RequestInit)=>Promise<Response>;capture?:()=>()=>boolean;
 request:(path:string,options?:RequestInit)=>Promise<any>};
const format=(s:string)=>new Date(s).toLocaleDateString('en-GB',{timeZone:'UTC',day:'numeric',month:'short',year:'numeric'});
const dayKey=(s:string)=>s.slice(0,10);
const initial=(name:string)=>name.split('@')[0].split(/[ ._-]/).filter(Boolean).slice(0,2).map(n=>n[0]).join('').toUpperCase()||'?';
const message=(e:unknown)=>e instanceof Error?e.message:'Unable to load this record.';
const paths:Record<string,string>={
 gaps:'M12 3 2 21h20L12 3Zm0 6v5m0 2v2',horizon:'M2 17h20M4 21h16M6 17a6 6 0 0 1 12 0M12 3v5m-9 0 3 3m15-3-3 3',
 open:'M3 13 6 4h12l3 9v7H3Zm0 0h5l2 3h4l2-3h5',mine:'M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM4 21v-2a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v2',
 flagged:'M5 21V4c5-5 9 4 15 0v10c-6 4-10-5-15 0',overdue:'M12 7v5l4 2M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0',
 calendar:'M4 5h16v16H4ZM4 10h16M8 3v4m8-4v4M8 14h2m3 0h2m-7 3h2',
 review:'M4 4h16v16H4Zm4 8 3 3 5-6',sources:'M8 12h8m-6-6H7a6 6 0 1 0 0 12h3m4 0h3a6 6 0 1 0 0-12h-3',
 files:'M3 5h7l2 3h9v12H3Zm0 6h18',complete:'m4 13 5 5L20 6',unassigned:'M3 7h18M3 12h18M3 17h12',
 tools:'M4 4h6v6H4Zm10 0h6v6h-6ZM4 14h6v6H4Zm10 0h6v6h-6Z',
 search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6',add:'M12 4v16M4 12h16',
 refresh:'M20 11a8 8 0 1 0-2 7m2-13v6h-6'
};
function Icon({name}:{name:string}){return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]}/></svg>}

export default function Desk({startWithDay=false,org,user,orgs,switchOrg,request,requestResponse,capture}:Props){
 const href=(path:string,values:Record<string,string>={})=>workspaceHref(path,org,values);
 const [initialTask]=useState(()=>{
  if(!startWithDay||typeof window==='undefined')return '';
  const params=new URLSearchParams(window.location.search),value=params.get('taskId')||'';
  return params.get('organizationId')===org&&workUuid(value)?value:'';
 });
 const [folder,setFolder]=useState<Folder>(initialTask?'open':startWithDay?'mine':'open'),[month,setMonth]=useState(()=>new Date().toISOString().slice(0,7));
 const [day,setDay]=useState(''),[sort,setSort]=useState(startWithDay?'due':'recent'),[page,setPage]=useState(1),[search,setSearch]=useState(''),[q,setQ]=useState('');
 const [flags,setFlags]=useState<string[]>([]),flagKey='regpilot:desk:'+user+':'+org;
 const [selected,select]=useState(''),[serial,reload]=useState(0),[notice,tell]=useState(''),[failure,fail]=useState('');
 const [busy,lock]=useState(false),saving=useRef(false),[mobile,show]=useState<'list'|'read'|'folders'>(startWithDay?'read':'list');
 const [creating,compose]=useState(false),[tools,launch]=useState(false),[find,filterTools]=useState('');
 const [service,changeService]=useState<Service|'morning'|'weekly'|null>(startWithDay&&!initialTask?'morning':null);
 const [linked,link]=useState(initialTask),[generation,restart]=useState(0);
 const [officeKey,markOffice]=useState(''),[existing,existingId]=useState('');
 const [draft,edit]=useState({title:'',assigneeId:'',category:'Internal',dueDate:'',notes:''});
 const [list,setList]=useState<{key:string;data:Inbox}|null>(null),[detail,setDetail]=useState<{key:string;data:Detail}|null>(null);
 const [listError,badList]=useState(''),[readError,badRead]=useState('');
 const today=new Date().toISOString().slice(0,10);
 const refresh=useCallback(()=>reload(n=>n+1),[]);
 const begin=()=>{if(saving.current)return false;saving.current=true;lock(true);fail('');tell('');return true;};
 const end=()=>{saving.current=false;lock(false);};
 const view=['files','flagged','calendar','gaps','horizon'].includes(folder)?'open':folder;
 const params=new URLSearchParams({organizationId:org,desk:'1',view,sort,month,q,page:String(page)});
 if(folder==='calendar')params.set('day',day);
 if(folder==='flagged')params.set('flags',flags.join(','));
 if(folder==='files')params.set('files','1');
 if(folder==='gaps'||folder==='horizon')params.set('queue',folder);
 const endpoint='/api/workspace/work?'+params,listKey=serial+endpoint;
 const data=list?.key===listKey?list.data:null;
 const id=linked||data?.items.find(t=>t.id===selected)?.id||data?.items[0]?.id||'';
 useEffect(()=>{
  // Keep a link opened from Teams tied to the visible task, even after switching folders.
  if(!initialTask)return;
  const url=new URL(window.location.href);
  if(url.searchParams.get('organizationId')===org&&url.searchParams.get('taskId')===initialTask&&linked!==initialTask){
   url.searchParams.delete('taskId');
   window.history.replaceState(window.history.state,'',url.pathname+url.search+url.hash);
  }
 },[initialTask,linked,org]);
 const detailKey=org+':'+id+':'+serial;
 const current=!readError&&detail?.key===detailKey?detail.data:null;
 const task=current?.task;
 const admin=data?.role==='ADMIN'||data?.role==='OWNER';
 const [suggesting,suggest]=useState(false);
 const [attachMode,attach]=useState(false);
 const searchRef=useRef<HTMLInputElement>(null);
 const pane=useRef<HTMLElement>(null);
 useEffect(()=>{if(pane.current)pane.current.scrollTop=0;},[id,creating,tools,service,notice,failure]);
 useEffect(()=>{try{setFlags(flagList(localStorage.getItem(flagKey)));}catch{tell('Flags will last for this visit.');}},[flagKey]);
 useEffect(()=>{
  const cancel=new AbortController();
  badList('');
  request(endpoint,{signal:cancel.signal}).then((body:Inbox)=>{
   if(body.organizationId!==org||body.actorId!==user)throw Error('Workspace changed. Refresh to continue.');
   if(!cancel.signal.aborted)setList({key:listKey,data:body});
  }).catch(e=>{if(!cancel.signal.aborted)badList(message(e));});
  return ()=>cancel.abort();
 },[request,endpoint,listKey,org,user]);
 useEffect(()=>{
  badRead('');setDetail(null);
  if(!id||creating||tools||service)return;
  const cancel=new AbortController();
  request('/api/workspace/work?'+new URLSearchParams({organizationId:org,taskId:id}),{signal:cancel.signal}).then((body:Detail)=>{
   if(body.organizationId!==org||body.task.id!==id)throw Error('Task identity changed. Refresh to continue.');
   if(!cancel.signal.aborted)setDetail({key:detailKey,data:body});
  }).catch(e=>{if(!cancel.signal.aborted)badRead(message(e));});
  return ()=>cancel.abort();
 },[request,detailKey,id,org,creating,tools,service]);
 useEffect(()=>{
  function keys(e:KeyboardEvent){
   if(e.key==='/'&&!e.altKey&&!e.ctrlKey&&!e.metaKey&&!['INPUT','TEXTAREA','SELECT'].includes((e.target as HTMLElement).tagName)){
    e.preventDefault();searchRef.current?.focus();
   }
  }
  window.addEventListener('keydown',keys);return ()=>window.removeEventListener('keydown',keys);
 },[]);
 function go(next:Folder,date=''){
  if(busy)return;
  attach(false);suggest(false);
  link('');compose(false);changeService(null);launch(false);setFolder(next);setDay(date);if(next==='calendar')setMonth(date.slice(0,7));select('');setPage(1);setSearch('');setQ('');show('list');fail('');tell('');
 }
 function flag(value:string){
   if(!flags.includes(value)&&flags.length>=100){fail('Remove a flag before adding another. This device can keep 100 flags per workspace.');return;}
   const next=flags.includes(value)?flags.filter(f=>f!==value):[...flags,value];
   setFlags(next);
   try{localStorage.setItem(flagKey,JSON.stringify(next));}catch{tell('Flags will last for this visit.');}
 }
 async function fileAction(file:Detail['task']['evidence'][number],decision?:'APPROVED'|'REJECTED',notes=''){
  if(!requestResponse||!capture||!begin())return;
  const valid=capture(),url='/api/workspace/evidence/'+encodeURIComponent(file.id);
  try{
   if(!decision){
    const res=await requestResponse(url+'?organizationId='+encodeURIComponent(org));
    const bytes=await res.blob();
    if(!valid())return;
    const local=URL.createObjectURL(bytes),a=document.createElement('a');
    a.href=local;a.download=file.filename;a.click();setTimeout(()=>URL.revokeObjectURL(local),3000);
    tell('Download prepared. Check the original before reviewing.');
   }else{
    await request(url,{method:'PATCH',headers:{'Content-Type':'application/json'},
     body:JSON.stringify({organizationId:org,decision,notes,version:file.reviewVersion})});
    if(valid()){tell(decision==='APPROVED'?'File review saved. Check task requirements separately.':'File rejected. Decision recorded.');refresh();}
   }
  }catch(e){if(valid())fail(message(e)+' Check the current version before retrying.');}finally{end();}
 }
 async function save(operation:string,payload:Record<string,unknown>|FormData,after?:(result:any)=>void){
  if(!begin())return;
  try{
   const result=payload instanceof FormData?await request('/api/workspace/evidence',{method:'POST',body:payload}):
    await request('/api/workspace/work',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({operation,organizationId:org,...payload})});
   if(operation==='preview'){after?.(result);return;}
   if(operation==='file'||operation==='create')attach(false);
   if(operation==='create'){
    markOffice('');
    if(result.reused){
     existingId(result.id);tell('Already imported. The original task has been kept.');
     edit({title:'',assigneeId:'',category:'Internal',dueDate:'',notes:''});compose(false);return;
    }
    link(result.id);setFolder('open');setSearch('');setQ('');setSort('recent');setPage(1);select(result.id);
    compose(false);edit({title:'',assigneeId:'',category:'Internal',dueDate:'',notes:''});show('read');
   }
   tell(({create:'Task created.',start:'Task started.',apply:'Changes saved.',file:'File received. Check its scan and review status.'} as Record<string,string>)[operation]);
   refresh();
  }catch(e){fail(message(e)+' Check the saved record before retrying.');}finally{end();}
 }
 function openService(next:Service|'morning'|'weekly'){
  attach(false);suggest(false);
  if(next==='morning'){
   setFolder('mine');setSort('due');setDay('');setSearch('');setQ('');setPage(1);select('');link('');
  }
  changeService(next);compose(false);launch(false);show('read');tell('');fail('');
 }
 function importItem(item:OfficeItem){
  if((draft.title||draft.notes||draft.assigneeId||draft.dueDate)&&!window.confirm('Replace the unfinished draft with this selection?'))return;
  const category={mail:'Outlook',events:'Calendar',files:'SharePoint'}[item.kind];
  markOffice(item.key);edit({title:item.name,category,notes:'Selected from '+category+(item.date?' · '+item.date+' UTC':''),assigneeId:members.some(m=>m.user.id===user)?user:'',dueDate:''});
  changeService(null);compose(true);tell('');fail('');
 }
 const members=data?.members??[];
 const ownerOptions=members.map(({user:u})=><option key={u.id} value={u.id}>{u.email}</option>);
 const writable=!!data&&data.role!=='VIEWER';
 const calendar=data?.calendar??{};
 const title=folder==='calendar'?format(day||today):folders[folder];
 const source=task?safeWorkSource(task.sourceUrl):null;
 const references=task?researchLinks(task.title+'\n'+(task.notes||'')):[];
 function pick(value:string){if(busy)return;link('');select(value);show('read');compose(false);changeService(null);launch(false);fail('');tell('');}
 const home=service==='morning';
 const actions=home&&suggesting?findActions(search,writable):[];
 function useShortcut(key:ReturnType<typeof findActions>[number]['key']){
  suggest(false);setSearch('');setQ('');
  if(key==='new')newTask();
  else if(key==='office'||key==='monitor')openService(key);
  else if(key==='upload'){go('open');attach(true);}
  else go(key,key==='calendar'?today:'');
 }
 const next=current&&current.workflow.stage!=='COMPLETED'?guideStep(current.workflow,writable):null;
 const reading=current?.sourceObservations?.items[0];
 const finding=reading?.exceptions[0];
 function newTask(){
  if(!writable||busy)return;
  attach(false);suggest(false);compose(true);changeService(null);launch(false);show('read');fail('');tell('');
 }
 function jump(target:string){
  const section=document.getElementById(target);
  if(!section)return;
  if(target==='task-files'){
   const row=section.querySelector<HTMLDetailsElement>('details[data-reviewable=true]');
   if(row){row.open=true;row.querySelector('summary')?.focus();row.scrollIntoView({block:'start'});return;}
  }
  section.focus();section.scrollIntoView({block:'start'});
 }
 const basic:Folder[]=['open','mine','review','calendar','files'];
 function folderButton(key:Folder){
  return <button key={key} aria-pressed={!service&&!creating&&!tools&&folder===key} disabled={busy} onClick={()=>go(key,key==='calendar'?today:'')}>
    <Icon name={key}/>{folders[key]}<span>{key==='flagged'?flags.length:key==='calendar'||key==='files'?'':data?.counts[key]}</span>
   </button>;
 }
 function serviceButton(k:Service|'morning'|'weekly'){
  return <button key={k} disabled={busy} aria-pressed={service===k} onClick={()=>openService(k)}>
   <Icon name={{morning:'calendar',weekly:'review',report:'tools',monitor:'horizon',office:'open'}[k]}/>{{morning:'My day',weekly:'Weekly results',report:'Daily report',monitor:'Control monitoring',office:'Microsoft 365'}[k]}</button>;
 }
 return <div className={css.desk} data-pane={mobile} data-home={home}>
  <header className={css.top}>
   <button type="button" onClick={()=>{changeService(null);launch(true);compose(false);show('read');}} disabled={busy} aria-label="All workspace tools"><Icon name="tools"/></button>
   <b>RegPilot <span>Desk</span></b>
   <form role="search" onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))suggest(false);}}
    onKeyDown={e=>{if(e.key==='Escape'){searchRef.current?.focus();suggest(false);}}}
    onSubmit={e=>{e.preventDefault();if(!busy){suggest(false);link('');setQ(search.trim());setPage(1);select('');show('list');changeService(null);launch(false);compose(false);}}}>
    <button type="submit" aria-label="Search folder"><Icon name="search"/></button>
    <input ref={searchRef} type="search" maxLength={120} aria-label={home?"Search my tasks":"Search this folder"} onFocus={()=>suggest(true)} placeholder={home?"Find a task or action, e.g. upload proof":folder==="files"?"Search files and tasks":"Search this folder    /"} disabled={busy} value={search} onChange={e=>{suggest(true);setSearch(e.target.value);if(!e.target.value){setQ('');setPage(1);}}}/>
    {!!actions.length&&<div className={css.shortcuts} onMouseDown={e=>e.preventDefault()} role="group" aria-label="Suggested actions">
     {actions.map(a=><button key={a.key} type="button" disabled={busy} onClick={()=>useShortcut(a.key)}>{a.label} <span aria-hidden="true">→</span></button>)}
     <button type="submit" disabled={busy}>Search my tasks for “{search.trim()}”</button>
    </div>}
   </form>
   <select aria-label="Organisation" disabled={busy} value={org} onChange={e=>switchOrg(e.target.value)}>{orgs.map(o=><option key={o.id} value={o.id}>{o.name}</option>)}</select>
   <button aria-label="Refresh desk" disabled={busy} onClick={()=>{refresh();if(service==='morning')restart(n=>n+1);}}><Icon name="refresh"/></button>
  </header>
  <nav className={css.side} aria-label="Desk folders">
   {!home&&writable&&<button className={css.primary} disabled={busy} onClick={newTask}><Icon name="add"/>New task</button>}
   <small>Workspace</small>
   {serviceButton('morning')}
   {basic.map(folderButton)}
   <small>Tools</small>
   {serviceButton('office')}{serviceButton('monitor')}{serviceButton('weekly')}
   <details className={css.moreNav}>
    <summary>More folders</summary>
    {(Object.keys(folders) as Folder[]).filter(k=>!basic.includes(k)).map(folderButton)}
    {serviceButton('report')}
    <a href={href('/horizon')}>Regulatory briefing</a><a href={href('/team/intelligence')}>Impact review</a>
    <a href={href('/team/briefing')}>Reports</a><a href={href('/team/operations')}>Today</a>
   </details>
   <button disabled={busy} onClick={()=>{compose(false);changeService(null);launch(true);show('read');}}><Icon name="tools"/>All tools</button>
   <p>Private pilot · Use fictional or non-sensitive records.</p>
  </nav>
  <section className={css.list} aria-label="Work list" hidden={home}>
   <div className={css.mobile}><button onClick={()=>show('folders')}>Folders</button><button disabled={busy} onClick={()=>openService('morning')}>My day</button>
    <button disabled={!writable||busy} onClick={newTask}>＋ New task</button></div>
   <div className={css.heading}><h1>{title}</h1>
    <select value={sort} disabled={busy} aria-label="Sort tasks" onChange={e=>{setSort(e.target.value);setPage(1);select('');}}>
     <option value="recent">Latest</option><option value="due">Due date</option>
    </select>
   </div>
   {folder==='calendar'&&<div className={css.calendar}>
    <div><button aria-label="Previous month" disabled={busy||month==='2000-01'} onClick={()=>{const m=shiftMonth(month,-1);setMonth(m);go('calendar',m+'-01');}}>‹</button>
    <strong>{new Date(month+'-01').toLocaleDateString('en-GB',{month:'long',year:'numeric',timeZone:'UTC'})}</strong>
    <button aria-label="Next month" disabled={busy||month==='2100-12'} onClick={()=>{const m=shiftMonth(month,1);setMonth(m);go('calendar',m+'-01');}}>›</button></div>
    <div className={css.grid}>{['Mo','Tu','We','Th','Fr','Sa','Su'].map(n=><span key={n}>{n}</span>)}
     {calendarDays(month).map((d,i)=>d?<button key={d} aria-label={format(d)+' · '+(calendar[d]||0)+' due'} aria-pressed={day===d} disabled={busy} onClick={()=>go('calendar',d)}>{+d.slice(-2)}<small>{calendar[d]||''}</small></button>:<span key={i}/>)}
    </div>
    <button disabled={busy} onClick={()=>{setMonth(today.slice(0,7));go('calendar',today);}}>Today</button> · Internal targets for open tasks, UTC
   </div>}
   {attachMode&&<p>Choose the task the file belongs to. Open Evidence and select your PDF or Word document.</p>}
   {folder==='gaps'&&<p>Open tasks without a clean file approved by someone other than the uploader. A file review alone cannot establish compliance.</p>}
   {folder==='horizon'&&<p>Open publication reviews and accepted regulatory follow-ups. Dates are internal targets. <a href={href('/horizon')}>Check the latest briefing ↗</a></p>}
   {folder==='flagged'&&<p>Flags are private to this account and workspace on this device.</p>}
   {q&&<p>Results for “{q}”</p>}
   {listError?<p role="alert">{listError}</p>:!data?<p role="status">Loading work…</p>:<>
    {!data.items.length&&<p>Nothing in this view. Select another folder or change your search.</p>}
    {data.items.map(row=><article className={css.item} key={row.id} data-active={row.id===id&&!creating&&!tools&&!service}>
     <button type="button" className={css.summary} disabled={busy} onClick={()=>pick(row.id)}>
      <i>{initial(row.ownerName)}</i>
      <span><span className={css.line}><b>{row.ownerName||'Unassigned'}</b><time data-late={row.status!=='COMPLETE'&&dayKey(row.dueDate)<today}>{format(row.dueDate)}</time></span>
      <strong>{row.title}</strong><small>{row.category} · {row.status.replaceAll('_',' ').toLowerCase()}{row._count.evidence?' · '+row._count.evidence+(row._count.evidence===1?' file':' files'):''}</small></span>
     </button>
     <button aria-label={'Flag '+row.title} disabled={busy} className={css.flag} aria-pressed={flags.includes(row.id)} onClick={()=>flag(row.id)}><Icon name="flagged"/></button>
    </article>)}
    <div className={css.pages}><button disabled={busy||data.page<=1} onClick={()=>{link('');setPage(data.page-1);select('');}}>Previous</button>
     <span>{data.total} {data.total===1?'task':'tasks'} · {data.page}/{data.pages}</span>
     <button disabled={busy||data.page>=data.pages} onClick={()=>{link('');setPage(data.page+1);select('');}}>Next</button></div>
   </>}
  </section>
  <main ref={pane} className={css.reader}>
   <div className={css.mobile}>
    {home?<><button onClick={()=>show('folders')}>☰ Menu</button><button onClick={()=>go('open')}>Team inbox →</button></>:
     <><button disabled={busy} onClick={()=>{compose(false);changeService(null);launch(false);show('list');}}>‹ Work list</button>
      <button disabled={busy} onClick={()=>openService('morning')}>My day</button></>}
   </div>
   {notice&&<p role="status" className={css.notice}>{notice}</p>}{failure&&<p role="alert" className={css.error}>{failure}</p>}
   {existing&&notice.startsWith('Already imported')&&<p><a href={href('/team/work',{taskId:existing})}>Open original task ↗</a></p>}
   {service==='weekly'?<WeeklyPanel key={org+serial} org={org} request={request}
     openTask={(value,completed)=>{go(completed?'complete':'open');link(value);select(value);show('read');}}/>:service==='morning'?<Morning key={generation} actorId={user} items={data?.items??null}
     today={today} error={listError} retry={refresh} newTask={newTask} office={()=>openService('office')} admin={admin} requestResponse={requestResponse} org={org} request={request} members={members} writable={writable} counts={data?.counts??{}}
     openFolder={go} updated={refresh} openTask={value=>{go(data?.items.some(t=>t.id===value)?'mine':'open');link(value);select(value);show('read');}}/>:service?<DeskService key={service==='office'?org+user:service+serial}
     manualTask={newTask} actorId={user} members={members} begin={begin} end={end} updated={refresh} workspaceName={orgs.find(o=>o.id===org)?.name||'this workspace'}
     openTask={value=>{go('open');link(value);select(value);show('read');}} service={service} org={org} request={request} writable={writable} admin={admin} counts={data?.counts??{}} useItem={importItem} openFolder={go}/>:tools?<><h2>All tools</h2><input type="search" className={css.find} placeholder="Search tools and actions" aria-label="Search workspace tools" value={find} onChange={e=>filterTools(e.target.value)}/>
     {(find.trim()?searchTools(find):toolGroups).map(group=><section className={css.tools} key={group.name}><h3>{group.name}</h3>{group.tools.map(t=><a href={href(t.href)} key={t.href}>{t.label} ↗</a>)}</section>)}
     {find.trim()&&!searchTools(find).length&&<p>No tools found. Try a different search.</p>}</>:
    creating?<form className={css.form} onSubmit={e=>{e.preventDefault();const values={...draft,category:draft.category.trim()||'Internal'};void save('create',officeKey?{...values,officeKey}:values);}}>
      <h2>New task</h2>
      <p className={css.formHelp}>Choose what needs doing, who will do it and when it’s due.</p>
      {officeKey&&<p className={css.guidance}>Check the title and notes before sharing them with this organisation. If this item is already a task, we’ll keep the original. <button type="button" onClick={()=>{markOffice('');edit({title:'',assigneeId:'',category:'Internal',dueDate:'',notes:''});}}>Discard selection</button></p>}
      <label>What needs doing?<input autoFocus required pattern=".*\S.*" placeholder="For example, check the supplier agreement" maxLength={160} value={draft.title} onChange={e=>edit({...draft,title:e.target.value})}/></label>
      {data?.membersLimited&&<p>Showing the first 200 eligible team members.</p>}
      <label>Assign to<select required value={draft.assigneeId} onChange={e=>edit({...draft,assigneeId:e.target.value})}><option value="">Choose a team member</option>{ownerOptions}</select></label>
      {members.some(m=>m.user.id===user)&&<div className={css.quick}><button type="button" aria-pressed={draft.assigneeId===user} onClick={()=>edit({...draft,assigneeId:user})}>Assign to me</button></div>}
      <label>Due date<input type="date" required min="2000-01-01" max="2100-12-31" value={draft.dueDate} onChange={e=>edit({...draft,dueDate:e.target.value})}/></label>
      <div className={css.quick}>{(['Today','Tomorrow','In a week'] as const).map((label,i)=>{
       const date=shiftDay(today,[0,1,7][i]);
       return <button type="button" key={label} aria-pressed={draft.dueDate===date} onClick={()=>edit({...draft,dueDate:date})}>{label}</button>;
      })}</div>
      <details className={css.moreFields} open={!!officeKey||undefined}>
      <summary>Category and notes{officeKey?' · check before sharing':' (optional)'}</summary>
      <label>Category<input placeholder="Internal" maxLength={80} value={draft.category} onChange={e=>edit({...draft,category:e.target.value})}/></label>
      <label>Notes<textarea rows={4} maxLength={500} value={draft.notes} onChange={e=>edit({...draft,notes:e.target.value})}/></label>
      </details>
      <div className={css.actions}><button className={css.primary} disabled={!writable||busy}>{busy?'Saving…':'Create task'}</button><button type="button" disabled={busy} onClick={()=>openService('morning')}>Back to my day</button></div>
    </form>:readError?<p role="alert">{readError}</p>:!task||!current?<p>{id?'Loading task…':'Select a task to read it here.'}</p>:
    <article key={task.id+task.updatedAt} className={css.letter} onChangeCapture={e=>{e.currentTarget.dataset.edited="true";}}>
     <small>{task.category} · {task.status==='COMPLETE'?'Completed':dueLabel(task.dueDate,today)}</small><h2>{current.monitor?task.title.replace(/^Review connected evidence: /,''):task.title}</h2>
     <div className={css.by}><i>{initial(task.ownerName)}</i><div><b>{task.ownerName}</b><br/>Internal target {format(task.dueDate)} · Updated {format(task.updatedAt)}</div></div>
     {task.notes&&!current.monitor&&<p className={css.notes}>{task.notes}</p>}
     {current.monitor&&<MonitorGuide result={current.monitor} org={org} admin={admin} request={request}
      busy={busy} begin={begin} end={end} taskId={task.id}
      recipients={writable&&!admin?members.filter(m=>m.role==='OWNER'||m.role==='ADMIN').map(m=>m.user.email):[]}
      openMonitor={()=>openService('monitor')}/>}
     {current.monitor&&<ReviewWatch current={current} busy={busy} request={request} refresh={refresh}/>}
     {current.sourceObservations&&!current.monitor&&<aside className={css.reason} aria-label="Why this was flagged">
      <strong>Why this was flagged</strong>
      {reading?<><p>{finding?finding.label:reading.changed?'The recorded checks changed.':'A connected check needs review.'}</p>
        {finding&&<p>{finding.nextStep}</p>}
        <small>Recorded {format(reading.capturedAt)} · Check the current reading before relying on it.</small></>:
        <p>There’s no verified reading attached. Check the connection before deciding what to do.</p>}
      {!!current.sourceObservations.unavailable&&<p>Some earlier readings couldn’t be verified.</p>}
      <button type="button" className={css.secondary} onClick={()=>openService('monitor')}>Check readings →</button>
     </aside>}
     {current.workflow.stage==='COMPLETED'&&<div className={css.step}><strong>Work complete</strong>
      <p>The outcome is recorded. You can check the record below or move on.</p>
      <button type="button" className={css.primary} onClick={()=>openService('morning')}>See what’s next →</button></div>}
     {attachMode&&writable&&task.status!=='COMPLETE'&&<section className={css.step} aria-label="Attach proof">
      <strong>Is this the right task?</strong><p>Check the title and owner before choosing your file.</p>
      <button className={css.primary} onClick={()=>jump('task-upload')}>Go to files ↓</button>
     </section>}
     {!attachMode&&next&&(!current.monitor||current.monitor.state==='PASS'||next.target==='task-files')&&<section className={css.step} aria-label="Next step">
      <strong>{next.step}</strong><p>{next.hint}</p>
      {next.target&&((next.target!=='task-files')||(requestResponse&&capture&&task.evidence.some(e=>e.canReview)))?
       <button className={css.primary} disabled={busy} onClick={()=>jump(next.target!)}>{next.target==='task-files'?'Inspect file':next.target==='task-upload'?'Go to files':'See completion check'} ↓</button>:
       current.workflow.canAct&&writable?<a href={current.workflow.href}>{current.workflow.label} →</a>:
       <button className={css.secondary} onClick={()=>jump('task-progress')}>See task progress ↓</button>}
      {!current.monitor&&writable&&current.workflow.actor!=='you'&&['FILE_REVIEW','ASSESSMENT_REVIEW'].includes(current.workflow.stage)&&
       <ReviewWatch current={current} busy={busy} request={request} refresh={refresh}/>}
     </section>}
     <div className={css.actions}>
      {current.canStart&&<button className={css.secondary} disabled={busy} onClick={()=>void save('start',{id,updatedAt:task.updatedAt})}>Start task</button>}
      <button aria-pressed={flags.includes(id)} disabled={busy} onClick={()=>flag(id)}><Icon name="flagged"/>{flags.includes(id)?'Unflag':'Flag'}</button>
      <a href={href('/team/work',{taskId:id})}>Full record ↗</a>
     </div>
     {(current.timed||(current.canStart&&task.assigneeId===user))&&<TaskTimer key={id+serial} org={org} request={request}
      requestResponse={requestResponse} taskId={id} updated={refresh} canStart={current.canStart}/>}
     <TaskTools org={org} task={task}/>
     {source&&<a href={source} target="_blank" rel="noreferrer">Open source · {new URL(source).hostname} ↗</a>}
     {admin&&task.intelligenceDecisions?.length>0&&<ActionReceipt org={org} taskId={task.id} request={request} requestResponse={requestResponse}/>}
     {folder==='horizon'&&<section className={css.guidance}>
      <strong>Check applicability</strong>
      <p>{!source?'Source link missing. ':task.sourceCheckedAt?'Source checked '+format(task.sourceCheckedAt)+'. ':'Check the current publication. '}
       Confirm jurisdiction, scope and exceptions. Record the provision and its exact wording before treating a date as a legal deadline.</p>
     </section>}
     {folder==='gaps'&&<section className={css.guidance}>
      <strong>{task.evidence.length?'Check the file reviews':'No files attached'}</strong>
      <p>{task.evidence.length?'Check the scan status and review decision on each file. Ask an independent colleague to review a clean copy.':'Attach the record that shows what was done, by whom and when. Then request independent review.'}</p>
      <a href={href('/team/evidence',{taskId:id})}>Open evidence for this task ↗</a>
     </section>}
     {references.length>0&&<section className={css.files}>
      <h3>Research references</h3>
      <small>Found in this task. Check each record before using it as evidence.</small>
      {references.map(ref=><a key={ref.href} href={ref.href} target="_blank" rel="noopener noreferrer">{ref.label} ↗</a>)}
     </section>}
     {current.canPlan&&<Planning data={current} options={ownerOptions} busy={busy} save={save}/>}
     <section className={css.files} id="task-files" tabIndex={-1}><h3>Evidence · {task.evidence.length}{current.evidenceLimited?'+':''}</h3>
      {task.evidence.map(f=><div key={f.id+f.reviewVersion}><a href={href('/team/evidence',{taskId:id,evidenceId:f.id})}>{f.filename} · {f.scanStatus==='CLEAN'?f.reviewStatus.replaceAll('_',' ').toLowerCase():f.scanStatus.replaceAll('_',' ').toLowerCase()}{f.reviewedAt?' · '+format(f.reviewedAt):''} ↗</a>
       {requestResponse&&capture&&f.scanStatus==='CLEAN'&&<details className={css.record} data-reviewable={f.canReview}>
        <summary>{f.canReview?'Inspect and review':'Inspect document'} · {f.filename} · version {f.reviewVersion}</summary>
        {f.canReview&&<p>Read the original first. Then choose a decision and explain why.</p>}
        <button disabled={busy} className={css.secondary} onClick={()=>void fileAction(f)}>Download verified original</button>
        <DocumentReader organizationId={org} evidenceId={f.id} request={requestResponse}/>
        {f.canReview&&<form className={css.decision} onSubmit={e=>{
         e.preventDefault();const form=new FormData(e.currentTarget),decision=form.get('decision');
         if(decision==='APPROVED'||decision==='REJECTED')void fileAction(f,decision,String(form.get('notes')||'').trim());
        }}>
         <label>Decision<select required name="decision" defaultValue=""><option value="" disabled>Choose a decision</option><option value="APPROVED">Approve file</option><option value="REJECTED">Reject file</option></select></label>
         <label>Why did you choose this?<textarea required rows={3} name="notes" minLength={20} maxLength={800} placeholder="Give a reason in 20–800 characters"/></label>
         <label><input required type="checkbox"/> I reviewed this original and confirm my decision.</label>
         <button className={css.primary} disabled={busy}>Save independent review</button>
        </form>}
       </details>}
      </div>)}
      {writable&&task.status!=='COMPLETE'&&<form id="task-upload" tabIndex={-1} onSubmit={e=>{e.preventDefault();const form=new FormData(e.currentTarget);form.set('organizationId',org);form.set('obligationId',id);form.set('reuseExactUpload','true');void save('file',form);}}>
       <p>Choose a PDF or Word document (.docx), then select Attach evidence. A colleague can review it once the scan is clear.</p>
       <input type="file" aria-label="Choose PDF or Word evidence" required name="file" accept=".pdf,.docx" disabled={busy}/><button disabled={busy}>Attach evidence</button>
      </form>}
     </section>
     {current.sourceObservations&&<section className={css.guidance}>
      <strong>Linked readings and notes</strong>
      {current.monitor&&task.notes&&<details><summary>Why this task opened</summary><p className={css.notes}>{task.notes}</p></details>}
      {current.sourceObservations.items.slice(0,3).map((r,i)=><details key={r.runId} open={!current.monitor&&i===0}>
       <summary>{format(r.capturedAt)} · {r.exceptionCount} of {r.checkCount} need review</summary>
       {r.exceptions.map((c,k)=><p key={k}><b>{c.status} · {c.label}</b><br/>{c.nextStep}</p>)}
       {r.changes.map((c,k)=><p key={k}>{c.label} · {c.before===c.after?'Value changed':c.before+' → '+c.after}</p>)}
       {(r.exceptionCount>r.exceptions.length||r.changeCount>r.changes.length)&&<small>Partial list. Inspect the full record for all checks.</small>}
      </details>)}
      {!current.sourceObservations.items.length&&<p>No verified reading is linked to this task.</p>}
      {current.sourceObservations.unavailable>0&&<p role="alert">Some linked readings could not be verified.</p>}
      <button className={css.secondary} onClick={()=>openService('monitor')}>Check current readings</button>
     </section>}
     <div id="task-progress" tabIndex={-1}><TaskProgress data={current} canInvite={admin}/></div>
     <div id="task-completion" tabIndex={-1}><CompletionPanel organizationId={org} taskId={id} currentStatus={task.status} busy={busy} request={request} beginAction={begin} endAction={end} onStatusChanged={refresh} onCompleted={()=>{link(id);tell('Task completed.');refresh();}}/></div>
     <details><summary>Activity history</summary>{current.history.map(event=><p key={event.id}>{format(event.createdAt)} · {event.action.replaceAll('_',' ')}</p>)}{current.historyLimited&&<small>Showing the latest 30 events.</small>}</details>
    </article>}
  </main>
 </div>;
}

function Planning({data,options,busy,save}:{data:Detail;options:React.ReactNode;busy:boolean;save:(action:string,payload:Record<string,unknown>,done?:(plan:Plan)=>void)=>Promise<void>}){
 const {task}=data;
 const [assignee,setAssignee]=useState(''),[due,setDue]=useState(''),[reason,explain]=useState(''),[preview,set]=useState<Plan|null>(null);
 const payload={items:[{id:task.id,updatedAt:task.updatedAt}],changes:{...(assignee?{assigneeId:assignee}:{}),...(due?{dueDate:due}:{})},reason};
 return <details><summary>Reassign or change date</summary><fieldset className={css.form} disabled={busy}>
  <label>New owner<select value={assignee} onChange={e=>{setAssignee(e.target.value);set(null);}}><option value="">Keep current owner</option>{options}</select></label>
  <label>New due date<input type="date" value={due} onChange={e=>{setDue(e.target.value);set(null);}}/></label>
  <label>Reason for change (20–500 characters)<textarea minLength={20} maxLength={500} value={reason} onChange={e=>{explain(e.target.value);set(null);}}/></label>
  {preview?<><p>Proposed owner · {preview.items[0].after.ownerName}<br/>Due · {preview.items[0].after.dueDate}</p>
    <button className={css.primary} onClick={()=>void save('apply',{...payload,token:preview.token})}>Confirm changes</button></>:
   <button disabled={(!assignee&&!due)||reason.trim().length<20} onClick={()=>void save('preview',payload,set)}>Preview changes</button>}
 </fieldset></details>;
}
