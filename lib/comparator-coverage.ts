import {benchmarkProducts} from './benchmark-products';
import {trialTracks} from './capability-trials';
import type {trialWorkspace} from './server/capability-trial-service';

type Trial=Awaited<ReturnType<typeof trialWorkspace>>['trials'][number];
const criteria=new Map(Object.entries(trialTracks).flatMap(([track,t])=>t.steps.map(s=>[s.row,{...s,track}] as const)));

export function comparatorCoverage(trials:Trial[],release:string){
 const byProduct=new Map<string,Trial[]>();
 for(const t of trials){
  const id=t.comparison?.productId??t.plannedComparator;
  if(t.release!==release||!id)continue;
  const runs=byProduct.get(id)??[];
  runs.push(t);byProduct.set(id,runs);
 }
 return benchmarkProducts.map(product=>{
  const runs=byProduct.get(product.id)??[];
  const rows=product.criteria.map(row=>{
   const step=criteria.get(row)!;
   const applicable=runs.filter(t=>t.track===step.track&&t.steps.includes(step.id));
   const accepted=new Set<string>(),failures=new Set<string>();
   for(const t of applicable){
    if(!t.current||!t.externalMarket||t.environment==='FIXTURE'||(step.id==='hosted'&&t.environment!=='PROTECTED_PILOT'))continue;
    const value=t.results.find(r=>r.step===step.id);
    if(value?.outcome==='FAIL')failures.add(t.id);
    if(!t.accepted||t.comparison?.productId!==product.id||!value||value.outcome!=='PASS')continue;
    if((['onboard','help'].includes(step.id)&&value.assisted)||(step.id==='answer'&&value.unsupported>0))continue;
    accepted.add(t.participantId);
   }
   const needed=['onboard','help'].includes(step.id)?5:1;
   return {step,accepted:accepted.size,needed,failures:failures.size,attempts:applicable.length};
  });
  return {product,rows,runs,covered:rows.filter(r=>r.accepted>=r.needed).length,failures:rows.reduce((n,r)=>n+r.failures,0)};
 });
}
