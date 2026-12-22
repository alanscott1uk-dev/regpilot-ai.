import {z} from 'zod';
import {groundSemanticOutput,semanticSchema,type SemanticInput} from './semantic';
import {hashValue} from './intelligence';

// Keep reference labels independent of the parser's 12-candidate output cap.
// An omitted duty must still count even if the model made no proposals at all.
const anchor=z.string().min(1).max(20000);
const reference=z.object({
 quote:anchor,kind:z.enum(['duty','prohibition','recommendation','exemption']),
 conditions:z.array(anchor),exceptions:z.array(anchor),dateQuotes:z.array(anchor)
}).strict();
type Label=z.infer<typeof reference>;
type Sample={input:SemanticInput;output:unknown;reference:Label[]};
const key=(l:Label)=>JSON.stringify([l.quote,l.kind,[...l.conditions].sort(),[...l.exceptions].sort(),[...l.dateQuotes].sort()]);
function summary(hit:number,falsePositive:number,miss:number){
 const precision=hit+falsePositive?hit/(hit+falsePositive):null;
 const recall=hit+miss?hit/(hit+miss):null;
 return {hit,falsePositive,miss,precision,recall,meetsPointTarget:precision!==null&&recall!==null&&precision>=.99&&recall>=.99};
}
export function evaluateExtraction(input:Sample[]){
 if(!Array.isArray(input)||!input.length||input.length>2000)throw Error('Invalid sample size');
 const seen=new Set<string>();
 const rows=input.map(({input,output,reference:labels},index)=>{
  if(typeof input.sourceId!=='string'||!input.sourceId.trim())throw Error('Missing source ID');
  const fingerprint=hashValue([input.text,input.profile]);
  if(seen.has(fingerprint))throw Error('Duplicate excerpt and profile');
  seen.add(fingerprint);
  const refs=z.array(reference).max(500).parse(labels);
  if(new Set(refs.map(key)).size!==refs.length)throw Error('Duplicate reference label');
  for(const label of refs){
   for(const q of [label.quote,...label.conditions,...label.exceptions,...label.dateQuotes]){
    const pos=input.text.indexOf(q);
    if(pos<0||input.text.indexOf(q,pos+1)>=0)throw Error('Missing or ambiguous reference anchor');
   }
  }
  const parsed=semanticSchema.parse(output);
  const result=groundSemanticOutput(parsed,input);
  const grounded=result.candidates.map(c=>{
   const i=c.interpretation!;
   return {quote:c.quote,kind:i.kind,conditions:i.conditions.map(x=>x.quote),exceptions:i.exceptions.map(x=>x.quote),
    dateQuotes:i.dates.map(x=>x.quote)};
  });
  function score(proposals:Label[]){
   const remaining=new Map(refs.map((l,i)=>[key(l),i+1]));
   const unexpected:number[]=[];
   proposals.forEach((p,i)=>{if(!remaining.delete(key(p)))unexpected.push(i+1);});
   return {hit:refs.length-remaining.size,unexpected,missed:[...remaining.values()]};
  }
  return {row:index+1,raw:score(parsed.obligations),shown:score(grounded),candidateLimitReached:result.candidateLimitReached};
 });
 const total=(k:'raw'|'shown')=>summary(rows.reduce((s,r)=>s+r[k].hit,0),
   rows.reduce((s,r)=>s+r[k].unexpected.length,0),rows.reduce((s,r)=>s+r[k].missed.length,0));
 return {documents:rows.length,raw:total('raw'),shown:total('shown'),
  limited:rows.filter(r=>r.candidateLimitReached).map(r=>r.row),
  exceptions:rows.filter(r=>r.raw.unexpected.length||r.raw.missed.length||r.shown.unexpected.length||r.shown.missed.length),
  scope:'Exact passage, kind, conditions, exceptions and date quotations. Meaning and applicability require separate review.'};
}
