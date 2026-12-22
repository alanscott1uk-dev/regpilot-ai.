import {classifyPassage,languageSignals,passages} from './passages';

const stop=new Set('a and are as at be before by can do does for from have if in is it may must mustn need no not of on only or required shall should that the their this to unless where will with you your'.split(' '));
function terms(s:string){
 return new Set((s.toLowerCase().match(/\p{L}{3,}/gu)||[]).filter(t=>!stop.has(t)));
}
const figures=(s:string)=>(s.match(/\b\d+(?:[,.]\d+)*(?:\s*(?:hours?|days?|years?|months?|weeks?|%))?/gi)||[]).map(x=>x.toLowerCase().replace(/\s+/g,'')).sort().join('|');
function region(text:string){
 return [...(text.match(/\b(?:England|Wales|Scotland|Northern Ireland|Great Britain|United Kingdom)\b/gi)||[])].map(r=>r.toLowerCase()).sort().join('|');
}
// Surface differences, never infer which publication controls or grant an exemption.
export function compareDocuments(quote:string,body:string){
 const base=terms(quote),left=classifyPassage(quote);
 if(base.size<3||!left)return null;
 const matches=[];
 for(const passage of passages(body)){
  if(passage.quote.length>1800)continue;
  const right=classifyPassage(passage.quote);
  if(!right)continue;
  const other=terms(passage.quote);
  const shared=[...other].filter(word=>base.has(word));
  const overlap=2*shared.length/(base.size+other.size);
  if(shared.length<3||overlap<0.55)continue;
  const reasons:string[]=[];
  if(left!==right)reasons.push('Different instruction');
  if(figures(quote)!==figures(passage.quote))reasons.push('Different figures or periods');
  if(region(quote)!==region(passage.quote))reasons.push('Different territory wording');
  if(languageSignals(quote).conditional||languageSignals(passage.quote).conditional)reasons.push('Check conditions');
  matches.push({...passage,shared:shared.slice(0,8),overlap,reasons,language:right});
 }
 matches.sort((a,b)=>b.overlap-a.overlap||a.start-b.start);
 if(!matches.length)return null;
 const best=matches[0].overlap;
 const alternatives=matches.filter(m=>best-m.overlap<0.09);
 return {passages:alternatives.slice(0,2),ambiguous:alternatives.length>1,more:alternatives.length>2};
}
