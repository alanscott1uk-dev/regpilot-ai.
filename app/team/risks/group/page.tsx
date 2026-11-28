'use client';
import printStyles from './report.module.css';
import {useState} from 'react';
import WorkspaceNav from '../../../components/workspace-nav';
import EmailSignIn from '../../../components/email-sign-in';
import {useWorkspaceContext} from '../../../../lib/client/workspace-context';
import type {groupRiskReport} from '../../../../lib/server/group-risk-report';
import shell from '../../../workbench/workbench.module.css';
import ui from '../../../sop-builder/sop.module.css';
const gbp=(n:number|null)=>n===null?'Unknown':new Intl.NumberFormat('en-GB',{style:'currency',currency:'GBP',maximumFractionDigits:0}).format(n);
type Result=Awaited<ReturnType<typeof groupRiskReport>>;
export default function Group(){
 const w=useWorkspaceContext();
 return <div className={shell.app}><WorkspaceNav/><main className={shell.main}><div className={ui.body}><header className={ui.intro}><div><h1>Group risk report</h1><p>Review expected annual loss, treatment costs and exceptions across the companies you manage.</p></div></header>
 {w.loading?<p>Loading workspace…</p>:!w.signedIn?<EmailSignIn destination="/team/risks/group"/>:<Desk key={w.revision} w={w}/>}</div></main></div>;
}
const pence=(n:number|null)=>n===null?'Unknown':new Intl.NumberFormat('en-GB',{style:'currency',currency:'GBP'}).format(n/100);
function printReport(section:HTMLElement){
 const closed=Array.from(section.querySelectorAll('details:not([open])'));
 closed.forEach(detail=>detail.setAttribute('open',''));
 window.addEventListener('afterprint',()=>closed.forEach(detail=>detail.removeAttribute('open')),{once:true});
 window.print();
}
function exportReport(report:Result){
 const url=URL.createObjectURL(new Blob([JSON.stringify({format:'regpilot.group-risk.v1',exportedAt:new Date().toISOString(),...report},null,2)],{type:'application/json'}));
 const a=document.createElement('a');a.href=url;a.download='group-risk-'+report.digest.slice(0,12)+'.json';a.click();window.setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function Desk({w}:{w:ReturnType<typeof useWorkspaceContext>}){
 const orgs=w.organisations.filter(o=>['OWNER','ADMIN'].includes(o.role)),[choices,select]=useState<Record<string,string>>({}),[missing,setMissing]=useState(''),[month,setMonth]=useState(()=>new Date(Date.UTC(new Date().getUTCFullYear(),new Date().getUTCMonth()-1,1)).toISOString().slice(0,7)),[scope,setScope]=useState(false),[report,setReport]=useState<Result|null>(null),[busy,lock]=useState(false),[error,tell]=useState('');
 async function run(approve=false){
  const valid=w.capture(),entities=Object.entries(choices).map(([id,c])=>({id,annualTreatmentCostGbp:c===''?null:Number(c)}));if(!entities.length)return;
  lock(true);tell('');
  try{const v=await w.request('/api/workspace/risks/group?'+new URLSearchParams({organizationId:entities[0].id}),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({selection:{entities,month,includeSensitivity:true,missingSites:missing.split('\n').map(x=>x.trim()).filter(Boolean),scopeComplete:scope},...(approve&&report?{approveHash:report.digest}:{})})});if(valid())setReport(v);}
  catch(e){if(valid()){setReport(null);tell(e instanceof Error?e.message:'Report unavailable.');}}finally{if(valid())lock(false);}
 }
 return <><form className={ui.card} onSubmit={e=>{e.preventDefault();void run();}} onChange={()=>setReport(null)}><fieldset disabled={busy}><legend>Entities and finance assumptions</legend>{orgs.map(o=><div key={o.id}><label><input type="checkbox" checked={o.id in choices} onChange={e=>{const next={...choices};if(e.target.checked)next[o.id]='';else delete next[o.id];select(next);}}/> {o.name}</label>{o.id in choices&&<label>Annual treatment cost for {o.name} (£)<input type="number" min="0" max="1000000000" step="1" placeholder="Unknown" value={choices[o.id]} onChange={e=>select({...choices,[o.id]:e.target.value})}/></label>}</div>)}<label>Bill comparison month<input type="month" required min="1900-01" max="2099-12" value={month} onChange={e=>setMonth(e.target.value)}/></label><label>Missing sites or entities, one per line<textarea maxLength={1800} value={missing} onChange={e=>setMissing(e.target.value)}/></label><label><input type="checkbox" checked={scope} onChange={e=>setScope(e.target.checked)}/> I have checked the full reporting scope and possible overlapping losses.</label><button disabled={!Object.keys(choices).length}>Calculate group report</button></fieldset></form>
 {error&&<p role="alert">{error}</p>}{report&&<section className={ui.card+' '+printStyles.report}><h2>Group risk and treatment costs</h2><p>Calculated {new Date(report.calculatedAt).toLocaleString('en-GB')} · {report.rows.length} {report.rows.length===1?'entity':'entities'}</p><h3>Reporting coverage</h3><p>Baseline annual loss {gbp(report.baseline)} · After treatment and cost {gbp(report.afterTreatmentAndCost)} · Annual net reduction {gbp(report.annualNetReduction)}</p>{report.severityCases&&<details><summary>Annual loss sensitivity</summary><p>Each case holds event frequencies at their reviewed values and uses the selected loss per event across all included entities.</p><table><thead><tr><th>Loss per event</th><th>Baseline annual loss</th><th>After treatment and annual cost</th></tr></thead><tbody>{report.severityCases.map(c=><tr key={c.severity}><td>{c.severity}</td><td>{gbp(c.baseline)}</td><td>{gbp(c.afterTreatmentAndCost)}</td></tr>)}</tbody></table></details>}{report.missingSites.map(s=><p key={s}>{s} · missing</p>)}{report.rows.map(r=><article key={r.organizationId}><h3>{r.name}</h3><p>{r.risks} active risks · baseline {gbp(r.baseline)} · annual treatment cost {gbp(r.annualTreatmentCostGbp)}</p>{r.riskLines&&r.riskLines.length>0&&<details><summary>Inspect risk assumptions and evidence</summary>{r.riskLines.map(line=><p key={line.riskId}><a href={'/team/risks?'+new URLSearchParams({organizationId:r.organizationId,riskId:line.riskId})}>{line.title}</a> v{line.version} · {line.inputs?'Expected events per year '+line.inputs.before.eventsPerYear+' · loss per event (low, likely, high) '+[line.inputs.before.low,line.inputs.before.likely,line.inputs.before.high].map(gbp).join(', '):'Current evidenced assumptions missing'}{line.reviewedEvidence?' · evidence '+line.reviewedEvidence.id+' v'+line.reviewedEvidence.reviewVersion:''}</p>)}</details>}
 {r.billSample&&<section><h4>Gross treatment bills checked</h4><p>{r.billSample.month} {pence(r.billSample.currentPence)} · {r.billSample.prior} {pence(r.billSample.priorPence)} · change in sampled bills {pence(r.billSample.changePence)}</p>
 <p>Only bills manually linked to a risk appear here. Amounts use the provider bill date and include tax. Annual treatment budgets are entered separately.</p>
 {r.billSample.limited&&<p>More than 200 source bills. Totals withheld.</p>}{r.billSample.exceptions.map(e=><p key={e.receiptId}>{e.bill??e.receiptId} · {e.reason}</p>)}
 {r.billSample.lines.length>0&&<details><summary>Inspect {r.billSample.lines.length} bill receipts</summary>{r.billSample.lines.map(b=><p key={b.receiptId}>{b.issuedOn} · {pence(b.grossPence)} · {b.provider} business {b.business}, bill {b.externalId} · <a href={'/team/risks?'+new URLSearchParams({organizationId:r.organizationId,riskId:b.riskId})}>{b.riskTitle}</a> v{b.riskVersion} · checked {new Date(b.checkedAt).toLocaleString('en-GB')}</p>)}</details>}</section>}
 {r.exceptions.map((v,i)=><p key={i}>{v}</p>)}</article>)}<p>Expected annual losses add across distinct exposures. Each entity retains its local exceptions. Group loss percentiles require a joint model.</p><button type="button" onClick={e=>printReport(e.currentTarget.closest('section')!)}>Print board report or save PDF</button> <button type="button" onClick={()=>exportReport(report)}>Download report with source receipts (JSON)</button> {report.reviewedByYouAt?<p>Your finance review was recorded {new Date(report.reviewedByYouAt).toLocaleString('en-GB')}.</p>:<button disabled={busy} onClick={()=>void run(true)}>Record my review of these assumptions and exceptions</button>}</section>}</>;
}
