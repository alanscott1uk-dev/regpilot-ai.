'use client';
import type {PilotReceipt} from '../../../lib/pilot-receipt';
import RepositoryResults from './repository-results';
import {useEffect,useState} from 'react';
import type {useWorkspaceContext} from '../../../lib/client/workspace-context';
import type {StagingProductHistory} from '../../../lib/server/staging-product-probe';
import {profiles,profileFields} from '../../../lib/connectors/resource-control';
import type {ProductRead} from '../../../lib/connectors/product-recipes';
import styles from '../questionnaires/questionnaires.module.css';

type Grant={id:string;name:string;healthy:boolean;canVerify:boolean};
type Preview={productSettings?:{id:string;label:string;status:string;observed:string;nextStep:string}[];repositoryChecks?:PilotReceipt['checks'];providerHealth?:boolean|null;count:number;digest:string;reviewDigest?:string;checks?:{id:string;label:string;status:string;observed:string}[];observable?:boolean};
type LinkedProduct=Pick<ProductRead,'app'|'action'|'name'|'family'>&{accounts:number;available:number};
type Schedule={id:string;product:string;action:string;control:string;state:string;failureCode:string|null;lastSuccessAt:string|null;nextRunAt:string|null};
type Paused={id:string;version:number;repository:string};
export default function ProductMonitors({workspace,controls}:{workspace:ReturnType<typeof useWorkspaceContext>;controls:{id:string;title:string}[]}){
 const [query,setQuery]=useState(''),[products,setProducts]=useState<ProductRead[]>([]),[selected,setSelected]=useState('');
 const [offset,setOffset]=useState(0),[matches,setMatches]=useState<number|null>(null);
 const [enabled,setEnabled]=useState(false),[busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[error,setError]=useState('');
 const [accounts,setAccounts]=useState<Grant[]>([]),[account,setAccount]=useState(''),[control,setControl]=useState(controls[0]?.id??'');
 const [link,setLink]=useState(''),[sample,setSample]=useState<Preview|null>(null),[paused,setPaused]=useState<Paused[]>([]);
 const [profile,setProfile]=useState(''),[mapping,setMapping]=useState<Record<string,string>>({});
 const [created,setCreated]=useState<{org:string;id:string}|null>(null);
 const [renewal,setRenewal]=useState<{id:string;version:number;requestId:string}|null>(null);
 const {request,organizationId,capture}=workspace;
 const [latest,setLatest]=useState<{org:string;value:StagingProductHistory}|null>(null);
 const history=latest?.org===organizationId?latest?.value:null;
 const [schedulePage,setSchedulePage]=useState<{org:string;rows:Schedule[];next:string|null;asOf:string}|null>(null);
 const page=schedulePage?.org===organizationId?schedulePage:null;
 async function loadSchedules(after?:string){
  const valid=capture();setBusy(true);setError('');
  try{
   const r=await request('/api/workspace/product-monitors',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({organizationId,op:'SCHEDULES',after})});
   if(valid())setSchedulePage({org:organizationId,rows:r.schedules,next:r.next,asOf:r.asOf});
  }catch(e){if(valid())setError(e instanceof Error?e.message:'Could not load hourly schedules.');}
  finally{if(valid())setBusy(false);}
 }
 const [linked,setLinked]=useState<{org:string;rows:LinkedProduct[]}|null>(null);
 const linkedRows=linked?.org===organizationId?linked.rows:null;
 async function discoverLinked(){
  const valid=capture();setBusy(true);setError('');setLinked(null);
  try{
   const result=await request('/api/workspace/product-monitors',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({organizationId,op:'LINKED_PRODUCTS'})});
   if(valid())setLinked({org:organizationId,rows:result.products});
  }catch(e){if(valid())setError(e instanceof Error?e.message:'Could not find linked products.');}
  finally{if(valid())setBusy(false);}
 }
 const utc=(value:string)=>new Date(value).toISOString().replace('T',' ').slice(0,19);
 const [linkedProduct,setLinkedProduct]=useState('');
 useEffect(()=>{const key=new URLSearchParams(window.location.search).get('monitorProduct');
  setOffset(0);setMatches(null);
  if(key&&key.length<=200&&key.split('/').length===2){setLinkedProduct(key);setQuery(key.replace('/',' '));}
 },[organizationId]);
 const current=products.find(p=>p.app+'/'+p.action===selected);
 function clearSelection(){setCreated(null);setProfile('');setMapping({});setAccounts([]);setAccount('');setLink('');setSample(null);setRenewal(null);setNotice('');setError('');}
 useEffect(()=>{
  let stale=false;const valid=capture();
  const timer=window.setTimeout(async()=>{
   try{const r=await request('/api/workspace/product-monitors',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({organizationId,op:'SEARCH',q:query,offset})});
    if(stale||!valid())return;setProducts(r.products);setMatches(r.matches);setLatest(r.history?{org:organizationId,value:r.history}:null);setEnabled(r.enabled);setPaused(r.paused);setSelected(linkedProduct?(r.products.some((p:ProductRead)=>p.app+'/'+p.action===linkedProduct)?linkedProduct:''):(r.products[0]?r.products[0].app+'/'+r.products[0].action:''));clearSelection();
   }catch(e){if(!stale&&valid())setError(e instanceof Error?e.message:'Could not load product reads.');}
  },200);
  return ()=>{stale=true;window.clearTimeout(timer);};
 },[query,linkedProduct,offset,organizationId,request,capture]);
 function changePage(next:number){
  clearSelection();setSelected('');setProducts([]);setLinkedProduct('');setOffset(next);
 }
 async function operate(op:string,target?:Paused){
  const valid=capture();setBusy(true);setNotice('');setError('');
  const data={organizationId,op,...(op==='START_RENEWAL'?{id:target?.id,version:target?.version}:op==='VERIFY_RENEWAL'?renewal:
    {app:current?.app,action:current?.action,...(['APPROVE','PREVIEW'].includes(op)?{account,...(profile?{policy:{profile,mapping}}:{})}:{}),...(op==='DISCOVER'?{account,profile}:{}),...(op==='APPROVE'?{digest:sample?.digest,reviewDigest:sample?.reviewDigest,controlId:control,consent:true}:{})})};
  try{const r=await request('/api/workspace/product-monitors',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
   if(!valid())return;
   if(op==='START_RENEWAL'&&target){setRenewal({id:target.id,version:target.version,requestId:r.requestId});setLink(r.link);}
   if(op==='VERIFY_RENEWAL'){setPaused(old=>old.filter(p=>p.id!==renewal?.id));setRenewal(null);setLink('');setNotice('Account verified. The next scheduled read will record the recovery.');}
   if(op==='CONNECT'){setLink(r.link);setRenewal(null);}
   if(op==='ACCOUNTS'){setAccounts(r.accounts);setAccount(r.accounts.find((g:Grant)=>g.canVerify)?.id??'');setSample(null);setNotice(r.accounts.length+' linked accounts.');}
   if(op==='DISCOVER'){
    setSample(null);setMapping(Object.fromEntries(profileFields(profile).map(field=>[field,r.suggestions[field]??''])));
    setNotice(Object.keys(r.suggestions).length+' field paths matched. Review the mapping and enter any missing paths.');
   }
   if(op==='PREVIEW')setSample(r);
   if(op==='APPROVE'){setSample(null);setCreated({org:organizationId,id:r.id});setNotice('Hourly monitor enabled.');}
  }catch(e){if(valid())setError(e instanceof Error?e.message:'The product operation failed.');}
  finally{if(valid())setBusy(false);}
 }
 return <section className={styles.panel} id="product-monitors"><h2>Hourly product monitoring</h2>
  <p>Connect a customer account and choose the inventory that an hourly control should track. <a href="/product-integrations">Browse supported product reads</a></p>
  {history&&<section aria-label="Connected account monitoring"><h3>{history.product} · {history.action.replace(/-/g,' ')}</h3>
   {history.lastReadAt?<p>{history.reads} successful worker {history.reads===1?'read':'reads'} across {history.hours} UTC {history.hours===1?'hour':'hours'} in the past 24 hours.
    Latest inventory at {new Date(history.lastReadAt).toLocaleString('en-GB',{timeZone:'UTC'})} UTC contained {history.count} {history.count===1?'record':'records'}.</p>:<p>Awaiting the first successful worker read.</p>}
   <p>{history.previousDay.date} UTC · {history.previousDay.hours}/24 hours observed · {history.previousDay.failures} failed reads · {history.previousDay.changed} inventory changes · {history.previousDay.providerWarnings} provider warnings.
    {!!history.previousDay.missing.length&&<> Missing hours (UTC): {history.previousDay.missing.join(', ')}.</>}</p>
   {history.lastReadAt&&<RepositoryResults checks={history.checks} health={history.providerHealth}/>}
   {history.latestError&&<p role="status">The latest attempt failed ({history.latestError}). {history.latestError==='CREDENTIAL_REJECTED'?'Review the grant and renew the original account.':'Inspect the failure and next scheduled attempt in the connection history.'}</p>}
   {history.action==='list-repositories'&&<a href={'/team/trials?'+new URLSearchParams({organizationId,participant:'github'})}>Review a GitHub receipt with an assessor</a>}
  </section>}
  {enabled&&<button type="button" disabled={busy} onClick={()=>discoverLinked()}>Find products already connected</button>}
  {linkedRows&&<section aria-label="Linked product reads"><h3>Linked products</h3>
   {linkedRows.length?<><p>{new Set(linkedRows.map(r=>r.family)).size} distinct products have a linked account. Select a read to preview evidence and approve hourly collection.</p>
   <ul>{linkedRows.map(row=><li key={row.app+'/'+row.action}><button type="button" disabled={busy} onClick={()=>{
    if(current?.app===row.app&&current?.action===row.action)return;
    clearSelection();setOffset(0);setSelected('');setProducts([]);setMatches(null);setLinkedProduct(row.app+'/'+row.action);setQuery(row.app+' '+row.action);
   }}>{row.name} · {row.action}</button> · {row.available} of {row.accounts} linked accounts available for verification</li>)}</ul></>:<p>No linked accounts match a supported inventory read in this workspace.</p>}</section>}
  <button type="button" disabled={busy} onClick={()=>loadSchedules()}>{page?'Refresh hourly schedules':'View approved hourly schedules'}</button>
  {page&&<section aria-label="Approved hourly schedules"><h3>Approved hourly schedules</h3>
   {page.rows.length?<><p>As of {utc(page.asOf)} UTC</p><table><thead><tr><th>Product and control</th><th>Collection status</th><th>Last successful read (UTC)</th><th>Next due (UTC)</th></tr></thead>
    <tbody>{page.rows.map(row=><tr key={row.id}><td><a href={'/team/operations?'+new URLSearchParams({organizationId,view:'connections',connectionId:row.id})}>{row.product} · {row.action}</a><br/>{row.control}</td>
     <td>{row.state}{row.failureCode&&' · '+row.failureCode}</td><td>{row.lastSuccessAt?utc(row.lastSuccessAt):'Awaiting first read'}</td><td>{row.nextRunAt?utc(row.nextRunAt):'Paused'}</td></tr>)}</tbody></table>
    {page.next&&<button type="button" disabled={busy} onClick={()=>loadSchedules(page.next!)}>Next schedules</button>}</>:<p>No approved hourly product monitors in this workspace.</p>}</section>}
  <fieldset disabled={busy}><label>Find a product <input value={query} maxLength={100} onChange={e=>{clearSelection();setLinkedProduct('');setSelected('');setProducts([]);setOffset(0);setMatches(null);setQuery(e.target.value);}}/></label>
  {matches===0&&<p role="status">No inventory reads match this search.</p>}
  {matches!==null&&products.length>0&&<nav aria-label="Inventory read pages"><span aria-live="polite">Inventory reads {offset+1}–{offset+products.length} of {matches}</span>{' '}
   {offset>0&&<button type="button" onClick={()=>changePage(Math.max(0,offset-40))}>Previous reads</button>}{' '}
   {offset+products.length<matches&&<button type="button" onClick={()=>changePage(offset+products.length)}>Next reads</button>}</nav>}
  <label>Inventory read <select disabled={!products.length} value={selected} onChange={e=>{clearSelection();setSelected(e.target.value);}}>{products.map(p=><option key={p.app+'/'+p.action} value={p.app+'/'+p.action}>{p.name} · {p.action}</option>)}</select></label>
  {current&&(enabled?<><button type="button" onClick={()=>operate('CONNECT')}>Authorise account</button> <button type="button" onClick={()=>operate('ACCOUNTS')}>Refresh linked accounts</button></>:<p>Hosted reads require a Pipedream Connect project in this deployment. <a href="/product-monitors/setup.txt">Set up a project</a></p>)}
  {!!accounts.length&&<><label>Customer account <select value={account} onChange={e=>{setAccount(e.target.value);setSample(null);}}>{accounts.filter(g=>g.canVerify).map(g=><option key={g.id} value={g.id}>{g.name}{g.healthy?'':' · verify with a read'}</option>)}</select></label>
   <label>Checks to run hourly<select value={profile} onChange={e=>{const id=e.target.value;setProfile(id);setMapping(Object.fromEntries(profileFields(id).map(field=>[field,field])));setSample(null);}}>
    <option value="">{current?.app==='github'&&current.action==='list-repositories'?'Inventory and repository settings':(current?.app==='gitlab'&&current.action==='list-projects'||current?.app==='google_cloud'&&current.action==='list-buckets')?'Inventory and source settings':'Inventory only'}</option>{Object.entries(profiles).map(([id,p])=><option key={id} value={id}>{p.name} and inventory</option>)}</select></label>
   {profile&&<fieldset><legend>Source field paths for {profiles[profile].name}</legend>
    <button type="button" disabled={!account} onClick={()=>operate('DISCOVER')}>Find matching source fields</button>
    {profileFields(profile).map(field=><label key={field}>{field}<input value={mapping[field]??''} maxLength={150} onChange={e=>{setSample(null);setMapping({...mapping,[field]:e.target.value});}}/></label>)}
    <small>Use the field names returned by the product. Separate nested fields with a dot.</small></fieldset>}
   <button type="button" disabled={!account||Object.values(mapping).some(path=>!path.trim())} onClick={()=>operate('PREVIEW')}>Read sample</button></>}
  {sample&&<><p>{sample.count} unique identifiers returned. Hourly reads flag added and missing identifiers in this sample.</p>{sample.productSettings&&<section><h4>Source settings</h4>{sample.providerHealth===false&&<p role="status">The read succeeded with a separate connection-health warning.</p>}<ul>{sample.productSettings.map(check=><li key={check.id}><strong>{check.label}</strong> · {check.status}<br/>{check.observed} {check.status!=='PASS'&&check.nextStep}</li>)}</ul></section>}{sample.repositoryChecks&&<RepositoryResults checks={sample.repositoryChecks} health={sample.providerHealth??null}/>}{sample.checks&&<><table><caption>Mapped checks on the returned sample</caption><thead><tr><th>Check</th><th>Result</th><th>Resources</th></tr></thead><tbody>{sample.checks.map(c=><tr key={c.id}><td>{c.label}</td><td>{c.status}</td><td>{c.observed}</td></tr>)}</tbody></table>
    {sample.observable===false&&<p>At least one rule has no observable result. Check its field paths and read the sample again.</p>}</>}
   <label>Workspace control <select value={control} onChange={e=>setControl(e.target.value)}>{controls.map(c=><option key={c.id} value={c.id}>{c.title}</option>)}</select></label> <button type="button" disabled={!control||sample.observable===false} onClick={()=>operate('APPROVE')}>Approve sample and enable hourly monitoring</button></>}
  {!!paused.length&&<div><h3>Accounts requiring renewal</h3>{paused.map(p=><p key={p.id}>{p.repository.split(':').slice(1).join(' / ')} <button type="button" onClick={()=>operate('START_RENEWAL',p)}>Renew original account</button></p>)}</div>}
  {link&&<p><a href={link} target="_blank" rel="noreferrer">Open secure account authorisation ↗</a></p>}{renewal&&<button type="button" onClick={()=>operate('VERIFY_RENEWAL')}>Verify renewed grant</button>}
  </fieldset>{notice&&<p role="status">{notice}</p>}{created?.org===organizationId&&created&&<p><a href={'/team/operations?'+new URLSearchParams({organizationId,view:'connections',connectionId:created.id})}>View this monitor’s readings and recovery history</a></p>}{error&&<p role="alert">{error}</p>}</section>;
}
