// Offsets always refer to the exact stored excerpt, including CRLF and Unicode.
export function passages(text:string) {
  const rows:{quote:string;start:number;end:number}[]=[];
  let cursor=0;
  const add=(end:number)=>{
    const raw=text.slice(cursor,end),quote=raw.trim();
    const start=cursor+raw.indexOf(quote);
    if(quote)rows.push({quote,start,end:start+quote.length});
    cursor=end;
  };
  for(const m of text.matchAll(/[.!?]+(?=\s|$)|[\r\n]+/g))add(m.index!+m[0].length);
  add(text.length);
  return rows;
}

const exemption=/\b(?:not (?:normally )?required to|no longer (?:required to|need to|have to)|(?:do|does) not (?:need|have) to|(?:do|does)n['’]t (?:need|have) to|need not|needn['’]t|no (?:legal )?(?:duty|requirement|obligation) to|(?:is|are) exempt from)\b/gi;
const prohibition=/\b(?:must not(?! only\b)|shall not(?! only\b)|must never|mustn['’]t|(?:is|are) prohibited from|(?:is|are) forbidden to)\b/gi;
const duty=/\b(?:must(?! not only)|shall(?! not only)|required to|need to|have to)\b/i;
const advice=/\b(?:should|recommended to|advised to)\b/i;

export function languageSignals(quote:string){
  const text=quote.toLowerCase().replace(/\s+/g,' ');
  const noExemption=text.replace(exemption,' ');
  const rest=noExemption.replace(prohibition,' ');
  return {
    exemption:noExemption!==text,prohibition:rest!==noExemption,
    duty:duty.test(rest),advice:advice.test(rest),
    conditional:/\b(if|unless|except|where|when|provided that|subject to|other than|only applies)\b/i.test(text),
  };
}

export function classifyPassage(quote:string){
  const s=languageSignals(quote);
  if(s.prohibition)return 'prohibition';
  if(s.exemption)return 'exemption';
  if(s.duty)return 'mandatory-language';
  if(s.advice)return 'recommendation';
  return null;
}

// A real substring can omit a preceding negation, or import a number from a
// different part of the page. Reject clear conflicts without claiming entailment.
export function interpretationConflict(text:string,main:{quote:string;start:number;end:number},
  draft:{kind:string;action:string;subject:string;applicabilityReason:string},
  citations:{quote:string;start:number;end:number}[]){
  const sentences=passages(text).filter(s=>s.start<main.end&&s.end>main.start);
  const full=sentences.map(s=>s.quote).join(' ');
  const s=languageSignals(full);
  const action=languageSignals(draft.action);
  if(citations.some(c=>c.end<main.start-400||c.start>main.end+400))return 'remote qualification';
  if(draft.kind==='duty'&&(s.prohibition||s.exemption||action.prohibition||action.exemption||(!s.duty&&s.advice)))return 'duty conflicts with source or action';
  if(draft.kind==='prohibition'&&(s.exemption||(!s.prohibition&&(s.duty||s.advice))||action.duty))return 'prohibition conflicts with source or action';
  if(draft.kind==='recommendation'&&(s.prohibition||s.exemption||s.duty||action.duty||action.prohibition))return 'recommendation conflicts with source or action';
  if(draft.kind==='exemption'&&(s.prohibition||action.duty||action.prohibition||(!s.exemption&&!s.conditional&&(s.duty||s.advice))))return 'exemption conflicts with source or action';
  const numbers=(t:string)=>t.toLowerCase().match(/(?:[£$€]\s*)?\b\d+(?:[.,:/-]\d+)*(?:\s*%|\s+(?:working |business |calendar )?(?:minutes?|hours?|days?|weeks?|months?|years?)\b)?|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirty|sixty|ninety)\s+(?:working |business |calendar )?(?:hours?|days?|weeks?|months?|years?)\b/g)??[];
  // Individual numerals do not distinguish 1 June from 1 July with the same year.
  const dates=(t:string)=>t.toLowerCase().replace(/\s+/g,' ').match(/\b(?:\d{1,2}(?:st|nd|rd|th)? )?(?:january|february|march|april|may|june|july|august|september|october|november|december) (?:\d{1,2},? )?\d{4}\b/g)??[];
  const supportedDates=new Set([main,...citations].flatMap(c=>dates(c.quote)));
  if([draft.action,draft.subject,draft.applicabilityReason].some(v=>dates(v).some(d=>!supportedDates.has(d))))return 'unsupported calendar date';
  const cited=new Set([main,...citations].flatMap(c=>numbers(c.quote)));
  if(numbers([draft.action,draft.subject,draft.applicabilityReason].join(' ')).some(n=>!cited.has(n)))return 'unsupported figure or time period';
  return null;
}

const tokens=(s:string)=>new Set(s.toLowerCase().match(/[\p{L}\p{N}]+/gu)??[]);
export function comparePassage(quote:string,previous?:string){
  if(!previous)return {state:'baseline' as const,prior:null};
  const candidates=passages(previous);
  const identical=candidates.filter(p=>p.quote===quote);
  if(identical.length===1)return {state:'same' as const,prior:identical[0]};
  if(identical.length>1)return {state:'ambiguous' as const,prior:null};
  const words=tokens(quote);
  const matches=candidates.map(p=>{
    const other=tokens(p.quote);
    let shared=0;
    for(const word of other)if(words.has(word))shared++;
    return {p,score:shared<4?0:2*shared/(words.size+other.size)};
  }).sort((a,b)=>b.score-a.score);
  if(!matches.length||matches[0].score<0.65)return {state:'unmatched' as const,prior:null};
  if(matches[1]&&matches[0].score-matches[1].score<0.10)return {state:'ambiguous' as const,prior:null};
  return {state:'similar' as const,prior:matches[0].p};
}
