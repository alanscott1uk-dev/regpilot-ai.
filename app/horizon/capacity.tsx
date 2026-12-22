'use client';
import {useState} from 'react';
import {scenario,type Capacity} from '../../lib/horizon/capacity';
import css from './capacity.module.css';

function Planner({data}:{data:Capacity}){
 const initial=scenario(data,0).minimum;
 const [input,setInput]=useState(String(data.estimate?Math.ceil(data.estimate.closures.rate):initial));
 const slots=/^\d{1,5}$/.test(input)&&Number(input)<=10000?Number(input):null;
 const plan=slots===null?null:scenario(data,slots);
 const max=Math.max(1,data.open,plan?.weeks[3].available??0);
 const estimate=data.estimate;
 return <>
   <div className={css.metrics}>
     <div><strong>{data.open}</strong>Open reviews</div>
     <div><strong>{data.overdue}</strong>Already overdue</div>
     <div><strong>{initial}</strong>Weekly slots needed¹</div>
     <div><strong>{plan?.weeks[3].projected??'—'}</strong>Projected open after 4 weeks</div>
   </div>
   <p>¹ Minimum constant weekly capacity to cover overdue work and existing targets by each week end. This assumes equally sized tasks and excludes new arrivals.</p>
   <div className={css.controls}>
     <label>Reviews the team can finish each week
       <input type="number" min="0" max="10000" step="1" value={input} onChange={e=>setInput(e.target.value)}/>
     </label>
     <button type="button" onClick={()=>setInput(String(initial))}>Try minimum capacity</button>
     {estimate&&<button type="button" onClick={()=>setInput(String(Math.ceil(estimate.closures.rate)))}>Use recent pace</button>}
   </div>
   {!plan?<p role="alert">Enter a whole number from 0 to 10,000.</p>:<>
    <p role="status">{slots!<initial?'Add '+(initial-slots!)+' weekly slots to cover known targets by each week end.':'Planned slots cover the current workload due by each week end. Verify individual dates and owners.'}</p>
    <div className={css.key}><span>Existing work due</span><span>Planned slots</span> Cumulative totals</div>
    {plan.weeks.map(w=><div className={css.row} key={w.end}>
      <span>By {w.end}</span>
      <div aria-hidden="true"><i style={{width:w.cumulative/max*100+'%'}}/><i style={{width:w.available/max*100+'%'}}/></div>
      <span>{w.cumulative} due · {w.available} slots</span>
      <strong>{w.shortfall?w.shortfall+' short':'Covered'}</strong>
    </div>)}
   </>}
   {data.reason&&<p className={css.warning}>Projection withheld. {data.reason} You can still test capacity against recorded target dates.</p>}
   {estimate&&<p>Based on the past four weeks, {estimate.arrivals.rate} new tasks arrived and {estimate.closures.rate} closed per week on average. The projection adds that arrival rate and subtracts your planned slots each week, rounding remaining work up.</p>}
   <details><summary>History and forecast checks</summary>
     <p>Includes horizon reviews and accepted intelligence tasks across this workspace. Uses recorded creation dates and the latest completion dates. Reopening or deleting a task can change the reconstructed history.</p>
     <table><thead><tr><th>Week ending</th><th>Opened</th><th>Completed</th></tr></thead>
       <tbody>{data.history.map(h=><tr key={h.end}><td>{h.end}</td><td>{h.arrivals}</td><td>{h.closures}</td></tr>)}</tbody>
     </table>
     {estimate&&<><p>Each of the last four weeks was estimated from the four weeks before it. Lower mean absolute error is better. Four comparisons give limited evidence.</p>
      <table><thead><tr><th>Error in tasks</th><th>Four-week mean</th><th>Last week alone</th></tr></thead>
      <tbody>{(['arrivals','closures'] as const).map(key=><tr key={key}><td>{key}</td><td>{estimate[key].meanError.toFixed(2)}</td><td>{estimate[key].lastWeekError.toFixed(2)}</td></tr>)}</tbody></table></>}
   </details>
   <small>Calculated {data.asOf.slice(0,16).replace('T',' ')} UTC · Scenarios leave tasks and dates unchanged.</small>
 </>;
}

export function CapacityPanel({orgId,request}:{orgId:string;request:(path:string)=>Promise<Capacity>}){
 const [data,setData]=useState<Capacity|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 async function load(){
   setError('');setBusy(true);setData(null);
   try{setData(await request('/api/workspace/horizon?'+new URLSearchParams({organizationId:orgId,view:'capacity'})));}
   catch(e){setError(e instanceof Error?e.message:'Could not load review history.');}
   finally{setBusy(false);}
 }
 return <section className={css.panel} aria-label="Review capacity">
  <div className={css.head}><div><h2>Four-week capacity plan</h2><span>Test your team’s workload against upcoming internal targets.</span></div>
   <button type="button" disabled={busy} onClick={load}>{busy?'Calculating…':data?'Recalculate':'Plan review capacity'}</button></div>
   {error&&<p role="alert">{error}</p>}
   {data&&<Planner data={data}/>}
 </section>;
}
