'use client';
import {useEffect,useState} from 'react';
import type {ReviewImpact} from '../../../lib/server/review-impact';
import {workspaceHref} from '../../../lib/client/workspace-context';
import css from './impact.module.css';

export type MappingChoice={controlId:string;version:number;rationale:string};
type Props={
  runId:string;candidateKey:string;orgId:string;
  request:(path:string,options?:RequestInit)=>Promise<ReviewImpact>;
  canLink:boolean;busy:boolean;mapping:MappingChoice|null;
  choose:(choice:MappingChoice|null)=>void;
  members:{user:{id:string;email:string}}[];setOwner:(id:string)=>void;
};
const explanations={
  baseline:'This is the first available capture.',
  same:'The same sentence appears in the previous capture. Check the surrounding conditions.',
  similar:'Possible earlier wording. The comparison uses shared words. Confirm that both passages refer to the same rule.',
  unmatched:'No close earlier sentence was found. The text may be new, moved or reworded.',
  ambiguous:'Several passages could match. Compare the original documents manually.'
};

// Highlight only the span between the common prefix and suffix. Keep all punctuation and spaces.
function Passage({text,other}:{text:string;other:string}){
 const a=Array.from(text),b=Array.from(other);
 let left=0,right=0;
 while(left<a.length&&a[left]===b[left])left++;
 while(right<Math.min(a.length,b.length)-left&&a[a.length-1-right]===b[b.length-1-right])right++;
 return <p>{a.slice(0,left).join('')}<mark>{a.slice(left,a.length-right).join('')}</mark>{a.slice(a.length-right).join('')}</p>;
}

export function ImpactDetails({data,props}:{data:ReviewImpact;props:Props}){
 const {orgId,mapping,choose,busy}=props;
 const previous=data.comparison.prior?.quote;
 const link=(taskId:string)=>workspaceHref('/team/work',orgId,{taskId});
 return <div className={css.body}>
   {data.warnings.length>0&&<ul className={css.flags}>{data.warnings.map(w=><li key={w}>{w}</li>)}</ul>}
   {data.existing&&<p><strong>Work already exists for this passage</strong><br/><a href={link(data.existing.id)}>{data.existing.title} ↗</a>
    {data.existing.controlLinks.map(({control},i)=><span key={i}> · {control.title}</span>)}</p>}
   {!data.previousInvalid&&<p>{explanations[data.comparison.state]}</p>}
   {previous&&data.comparison.state==='similar'&&<div className={css.comparison}>
     <section><b>Previous · {data.previousAt?.slice(0,10)}</b><Passage text={previous} other={data.quote}/></section>
     <section><b>Current capture</b><Passage text={data.quote} other={previous}/></section>
   </div>}
   <details><summary>Inspect source context and fingerprints</summary>
     <p>{data.before}<mark>{data.quote}</mark>{data.after}</p>
     <small>Current · {data.sourceHash}</small>
     {data.previousHash&&<small>Previous · {data.previousHash}</small>}
   </details>
   <h4>Controls in this workspace</h4>
   {!data.matches.length?<p>No active control from an accepted programme matched these themes. Check the control register manually.</p>:
    <p>These controls share a theme. Verify scope and test procedures before reusing evidence.</p>}
   {data.matches.map(c=>{
     const owner=props.members.find(m=>m.user.id===c.ownerId);
     const chosen=mapping?.controlId===c.id;
     return <section key={c.id} className={css.control}>
       <strong>{c.title}</strong>
       <small>{c.theme} · {c.terms.length?'Matched '+c.terms.join(', '):'Suggested theme'} · Next review {c.nextReviewAt}</small>
       <p>{c.testProcedure}</p>
       {c.tasks.map(t=><div key={t.id} className={css.task}>
         <a href={link(t.id)}>{t.title} ↗</a>
         <small>{t.status.replaceAll('_',' ')} · Target {t.dueDate} · {t.evidence.independentlyReviewed} independently reviewed of {t.evidence.total} files{t.moreFiles?' (latest 20)':''}</small>
         <span>{t.evidence.nextStep}</span>
       </div>)}
       {!c.tasks.length&&<p>No linked tasks found.</p>}
       {c.moreTasks&&<small>Showing the three most recently updated tasks.</small>}
       {props.canLink&&!data.existing&&!data.stale&&<>
         <label><input type="checkbox" checked={chosen} disabled={busy}
           onChange={()=>choose(chosen?null:{controlId:c.id,version:c.version,rationale:''})}/> Link this control when I accept the task</label>
         {chosen&&mapping&&<>
           <label>Explain which part of this control applies (40–1,200 characters)
             <textarea rows={3} maxLength={1200} value={mapping.rationale} disabled={busy} onChange={e=>choose({...mapping,rationale:e.target.value})}/>
           </label>
           {owner&&<button type="button" disabled={busy} onClick={()=>props.setOwner(c.ownerId)}>Use control owner · {owner.user.email}</button>}
         </>}
       </>}
     </section>;
   })}
   {data.moreControls&&<p>Showing the first eight matching controls by next review date.</p>}
   {mapping&&<p>Only the selected control will be linked. Dismissing the recommendation creates no link.</p>}
 </div>;
}

export default function ImpactPanel(props:Props){
 const {request,orgId,runId,candidateKey}=props;
 const [attempt,setAttempt]=useState(0),[error,setError]=useState(''),[data,setData]=useState<ReviewImpact|null>(null);
 useEffect(()=>{
   if(!attempt)return;
   const controller=new AbortController();
   const query=new URLSearchParams({organizationId:orgId,candidateKey});
   request('/api/workspace/intelligence/'+runId+'?'+query,{signal:controller.signal}).then(result=>{
     if(result.runId!==runId||result.key!==candidateKey)throw Error('The recommendation changed. Refresh to try again.');
     if(!controller.signal.aborted)setData(result);
   }).catch(e=>{if(!controller.signal.aborted)setError(e.message||'Unable to load the comparison.');});
   return ()=>controller.abort();
 },[attempt,orgId,request,runId,candidateKey]);
 return <section aria-label="Impact review" className={css.panel}>
   {data?<ImpactDetails data={data} props={props}/>:<>
     {error&&<p role="alert">{error}</p>}
     <button type="button" disabled={props.busy||!!attempt&&!error} onClick={()=>{setError('');setAttempt(n=>n+1);}}>
      {error?'Retry comparison':attempt?'Checking saved sources…':'Compare wording, controls and evidence'}
     </button>
   </>}
 </section>;
}
