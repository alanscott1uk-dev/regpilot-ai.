export type DeskTrial={
 id:string;release:string;track:string;plannedComparator?:string;participantId:string;externalMarket?:string|null;
 startedAt:string;elapsedSeconds:number|null;accepted:boolean;current:boolean;environment:string;steps:string[];
 results:Array<{step:string;outcome:string;assisted:boolean;unsupported:number;edits:number}>;
 comparison:{productId?:string;method:string;edits:number;sameTasks:boolean;elapsedSeconds:number;evidenceId:string}|null;
};
function median(values:number[]){
 const sorted=[...values].sort((a,b)=>a-b),mid=Math.floor(sorted.length/2);
 return (sorted[mid]+sorted[Math.floor((sorted.length-1)/2)])/2;
}
/** One earliest attempt per participant and matched protocol. Retain failures in the denominator. */
export function pairedReview(runs:DeskTrial[],release:string|null,limited:boolean){
 if(limited||!release)return {withheld:limited?'Filter to one release in Trials to review all attempts.':'The deployed release could not be identified.',groups:[],excluded:runs.length};
 type Pair={id:string;ratio:number;seconds:number;edits:number;clean:boolean};
 const groups=new Map<string,{label:string;people:Set<string>;methods:Set<string>;pairs:Pair[];pending:number;repeat:number}>();
 let excluded=0;
 for(const r of [...runs].sort((a,b)=>a.startedAt.localeCompare(b.startedAt)||a.id.localeCompare(b.id))){
  if(r.release!==release||r.environment!=='PROTECTED_PILOT'||!r.externalMarket||!r.plannedComparator||!r.steps.length){excluded++;continue;}
  const c=r.comparison;
  const key=JSON.stringify([r.plannedComparator,r.track,r.externalMarket,r.steps]);
  const g=groups.get(key)??{label:[r.plannedComparator,r.externalMarket,r.track,r.steps.join(', ')].join(' · '),people:new Set<string>(),methods:new Set<string>(),pairs:[] as Pair[],pending:0,repeat:0};
  groups.set(key,g);
  if(g.people.has(r.participantId)){g.repeat++;continue;}
  g.people.add(r.participantId);
  if(!r.current||!r.accepted||!c||!c.sameTasks||!c.evidenceId||c.productId!==r.plannedComparator||
      !r.elapsedSeconds||!Number.isSafeInteger(r.elapsedSeconds)||r.elapsedSeconds<=0||
      !Number.isSafeInteger(c.elapsedSeconds)||c.elapsedSeconds<=0||!c.method.trim()||
      new Set(r.steps).size!==r.steps.length||
      r.results.length!==r.steps.length||!r.steps.every(step=>r.results.filter(x=>x.step===step).length===1)){g.pending++;continue;}
  g.methods.add(c.method.trim());
  const clean=r.results.every(v=>v.outcome==='PASS'&&!v.assisted&&v.unsupported===0);
  g.pairs.push({id:r.id,ratio:c.elapsedSeconds/r.elapsedSeconds,seconds:c.elapsedSeconds-r.elapsedSeconds,edits:c.edits-r.results.reduce((sum,v)=>sum+v.edits,0),clean});
 }
 return {withheld:null,excluded,groups:[...groups.values()].map(g=>{
  const clean=g.pairs.filter(p=>p.clean);
  const complete=g.methods.size===1&&!g.methods.has('')&&clean.length===g.people.size&&clean.length>=3;
  const speedRatio=complete?median(clean.map(p=>p.ratio)):null;
  const halfTime=complete?clean.filter(p=>p.ratio>=2&&p.edits>=0).length:null;
  return {label:g.label,speedRatio,halfTime,participants:g.people.size,reviewed:g.pairs.length,pending:g.pending,repeat:g.repeat,clean:clean.length,
   jointWins:clean.filter(x=>x.seconds>0&&x.edits>0).length,
   secondsSaved:complete?median(clean.map(p=>p.seconds)):null,editsSaved:complete?median(clean.map(p=>p.edits)):null};
 })};
}
