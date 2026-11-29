import {useMemo,useState} from 'react';
import {comparatorCoverage} from '../../../lib/comparator-coverage';
import {trialHref,trialStatus} from './trial-directory';
import type {trialWorkspace} from '../../../lib/server/capability-trial-service';
import css from './trials.module.css';

type View=Awaited<ReturnType<typeof trialWorkspace>>;
export default function ComparatorRegister({view,release}:{view:View;release:string}){
 const [query,search]=useState(''),[category,group]=useState(''),[market,chooseMarket]=useState('');
 const rows=useMemo(()=>comparatorCoverage(market?view.trials.filter(t=>t.externalMarket===market):view.trials,release),[view.trials,release,market]);
 const visible=rows.filter(r=>(!category||r.product.category===category)&&r.product.name.toLowerCase().includes(query.trim().toLowerCase()));
 return <section><h2>Competitor evidence</h2>
 <p>{rows.filter(r=>r.covered>0).length} of {rows.length} comparators have an independently accepted external comparison that meets a criterion for this release. {rows.filter(r=>r.runs.length).length} have a recorded trial.</p>
 {view.limited&&<p role="status">History is incomplete. Load earlier trials to include their evidence and failures.</p>}
 <div className={css.filters}><label>Find a comparator<input type="search" value={query} onChange={e=>search(e.target.value)}/></label>
 <label>Category<select value={category} onChange={e=>group(e.target.value)}><option value="">All categories</option>{[...new Set(rows.map(r=>r.product.category))].map(c=><option key={c}>{c}</option>)}</select></label><label>Participant market<select value={market} onChange={e=>chooseMarket(e.target.value)}><option value="">All markets</option><option value="UK">United Kingdom</option><option value="EU">European Union</option><option value="US">United States</option><option value="OTHER">Other market</option></select></label></div>
 {visible.map(({product,rows:checks,covered,failures,runs})=><details className={css.card} key={product.id}>
 <summary>{product.name} · {covered}/{checks.length} criteria evidenced{failures>0?' · failures observed':''}</summary>
 <p>{product.remaining}</p><ul>{checks.map(({step,needed,attempts,accepted,failures})=><li key={step.row}>
 <strong>{step.title}</strong><p>{accepted}/{needed} independently accepted external participants · {attempts} recorded trials · {failures} observed failures</p>
 <a href={trialHref(view.organizationId,{screen:'new',comparator:product.id,criterion:String(step.row),...(release?{release}:{})})}>Start this comparison</a></li>)}</ul>
 {!!runs.length&&<details><summary>Trial records ({runs.length})</summary><ul>{runs.map(t=><li key={t.id}><a href={trialHref(view.organizationId,{trialId:t.id})}>{t.startedAt} · {trialStatus(t)}</a> · {t.environment} · {t.externalMarket??'No external participant declared'}</li>)}</ul></details>}
 </details>)}
 {!visible.length&&<p>No comparators match the current filters.</p>}</section>;
}
