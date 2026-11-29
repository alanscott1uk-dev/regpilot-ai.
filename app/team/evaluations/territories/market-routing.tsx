'use client';
import {useState,useEffect,useRef} from 'react';
import {marketSectors} from '../../../../lib/horizon/market-sources';
import type {marketRoutingWorkspace} from '../../../../lib/server/market-routing-review';
import type {useWorkspaceContext} from '../../../../lib/client/workspace-context';

type Data=Awaited<ReturnType<typeof marketRoutingWorkspace>>;
const rate=(n:number,total:number)=>total?n+' / '+total+' ('+Math.round(100*n/total)+'%)':'No scored cases';
export default function MarketRouting({w}:{w:ReturnType<typeof useWorkspaceContext>}){
 const [data,show]=useState<Data|null>(null),[busy,lock]=useState(false),[message,tell]=useState('');
 const attempt=useRef<{key:string;id:string}|null>(null);
 const url='/api/workspace/market-routing?'+new URLSearchParams({organizationId:w.organizationId});
 useEffect(()=>{const valid=w.capture();let active=true;w.request(url).then(d=>{if(active&&valid())show(d);}).catch(e=>{if(active&&valid())tell(e.message);});return ()=>{active=false;};},[url,w.request,w.capture]);
 async function save(command:unknown){
  const valid=w.capture();lock(true);tell('');
  try{await w.request(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(command)});
   const next=await w.request(url);if(valid()){show(next);attempt.current=null;tell('Saved.');}}
  catch(e){if(valid())tell(e instanceof Error?e.message:'Could not save the sample.');}finally{if(valid())lock(false);}
 }
 return <section id="market-routing"><h2>Market alert accuracy</h2>
 <p>Check topic alerts against a second reviewer’s assessment of a dated UK, EU or US publication sample. Scores cover only the publications in that sample.</p>
 {message&&<p role="status">{message}</p>}
 {data?.canSeal&&<details><summary>Prepare an independent review</summary><form onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);
 const spec={market:f.get('market'),sector:f.get('sector'),scope:f.get('scope'),topics:f.get('topics')},key=JSON.stringify(spec);
 if(attempt.current?.key!==key)attempt.current={id:crypto.randomUUID(),key};
 void save({op:'seal',id:attempt.current.id,...spec});}}>
 <fieldset disabled={busy}><legend>Business and publication scope</legend>
 <label>Market<select name="market"><option value="UK">United Kingdom</option><option value="EU">European Union</option><option value="US">United States</option></select></label>
 <label>Business activity<select name="sector">{Object.entries(marketSectors).map(([id,s])=><option key={id} value={id}>{s.name}</option>)}</select></label>
 <label>Describe the operations the reviewer should assess<textarea required name="scope" minLength={15} maxLength={400}/></label>
 <label>Alert topics, separated by commas<input required name="topics" maxLength={700}/></label><button>Save dated sample</button></fieldset></form></details>}
 {data&&!data.samples.length&&<p>No samples have been saved in this workspace.</p>}
 {data?.samples.map(s=><details key={s.id}><summary>{s.market} · {marketSectors[s.sector].name} · {s.checkedAt.slice(0,10)} · {s.score?'Reviewed':'Awaiting independent review'}</summary>
 <p>{s.scope}</p><p>{s.records.length} publications sampled · {s.start} to {s.end}{s.more?' · additional matching publications exist':''}. <a href={s.source}>Publisher query</a></p>
 {s.score&&<><p>Missed relevant publications {rate(s.score.missed,s.score.missed+s.score.trueAlerts)} · false alerts among irrelevant publications {rate(s.score.falseAlerts,s.score.falseAlerts+s.score.correctExclusions)} · uncertain {s.score.uncertain}</p><p>Reviewer reasoning · {s.review?.reason}</p></>}
 {s.topics&&<p>Alert topics · {s.topics}</p>}
 <form onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);void save({op:'review',id:s.id,digest:s.digest,reason:f.get('reason'),
 labels:s.records.map((row,index)=>({id:row.id,reference:f.get('row-'+index)}))});}}><fieldset disabled={busy}><legend>Source publications</legend>
 {s.records.map((r,i)=><div key={r.id}><a href={r.url}>{r.title}</a><p>{r.date} · {r.detail}</p>
 {s.decisions&&<p>{s.decisions[i].phrase?'Alert matched “'+s.decisions[i].phrase+'”':'No alert'}{s.review&&' · Reviewer classified '+s.review.labels.find(l=>l.id===r.id)?.reference.toLowerCase()}</p>}
 {s.canReview&&<label>Relevance of {r.title}<select name={'row-'+i} defaultValue="" required><option value="" disabled>Choose a judgement</option><option value="RELEVANT">Relevant</option><option value="IRRELEVANT">Irrelevant</option><option value="UNCERTAIN">Uncertain</option></select></label>}</div>)}
 {s.canReview&&<><label>Reasons for your judgements<textarea required minLength={15} maxLength={600} name="reason"/></label><button>Record independent review</button></>}</fieldset></form>
 <details><summary>Sample identity</summary><p>Source SHA-256 <code>{s.sourceDigest}</code></p><p>Review scope SHA-256 <code>{s.digest}</code></p></details></details>)}</section>;
}
