import {matchingPhrase,searchPhrases} from './watchlists';

export type MarketReference='RELEVANT'|'IRRELEVANT'|'UNCERTAIN';
export function routeMarketPublications(records:{id:string;title:string;detail:string}[],topics:string){
 const phrases=searchPhrases(topics);
 if(!phrases.length||phrases.length>8||phrases.some(p=>p.length>80))throw Error('Enter one to eight comma-separated topics of up to 80 characters each.');
 return records.map(row=>({id:row.id,phrase:matchingPhrase({title:row.title,summary:row.detail},phrases)??null}));
}
export function scoreMarketRouting(decisions:{id:string;phrase:string|null}[],labels:{id:string;reference:MarketReference}[]){
 const byId=new Map(labels.map(r=>[r.id,r.reference]));
 if(labels.length!==decisions.length||byId.size!==labels.length||new Set(decisions.map(d=>d.id)).size!==decisions.length||decisions.some(r=>!byId.has(r.id)))
  throw Error('Classify every retained publication exactly once.');
 let trueAlerts=0,missed=0,falseAlerts=0,correctExclusions=0,uncertain=0;
 for(const d of decisions){
  const ref=byId.get(d.id);
  if(ref==='UNCERTAIN')uncertain++;
  else if(ref==='RELEVANT'){if(d.phrase)trueAlerts++;else missed++;}
  else if(d.phrase)falseAlerts++;else correctExclusions++;
 }
 return {trueAlerts,missed,falseAlerts,correctExclusions,uncertain};
}
