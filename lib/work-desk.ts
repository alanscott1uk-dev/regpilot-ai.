import {workDate,workUuid,WorkInputError,type WorkView} from './work-hub.mjs';
export type Folder=WorkView|'files'|'flagged'|'calendar'|'gaps'|'horizon';
export const folders:Record<Folder,string>={
 open:'Inbox',mine:'Assigned to me',flagged:'Flagged',overdue:'Overdue',review:'Needs review',
 calendar:'Calendar',gaps:'Evidence gaps',horizon:'Horizon reviews',files:'Files',sources:'Source follow-ups',unassigned:'Unassigned',complete:'Completed'
};
export type DeskQuery={month:string;day:string;ids:string[]|null;files:boolean;recent:boolean;queue?:'gaps'|'horizon'};
export function deskQuery(params:URLSearchParams):DeskQuery{
 const month=params.get('month')??'';
 workDate(month+'-01');
 const day=params.get('day')||'';
 if(day&&!workDate(day).startsWith(month+'-'))throw new WorkInputError('Choose a day within the displayed month.');
 const ids=params.has('flags')?(params.get('flags')||'').split(',').filter(Boolean):null;
 if(ids&&(ids.length>100||!ids.every(workUuid)))throw new WorkInputError('Invalid flag list.');
 const queue=params.get('queue')||undefined,files=params.get('files')==='1';
 if(queue!==undefined&&queue!=='gaps'&&queue!=='horizon')throw new WorkInputError('Unknown desk folder.');
 if(queue&&(day||ids!==null||files||(params.get('view')||'open')!=='open'))throw new WorkInputError('Choose one desk folder.');
 return {month,day,ids,files,recent:params.get('sort')==='recent',queue};
}
export function shiftMonth(month:string,delta:number){
 const d=new Date(month+'-01T00:00:00Z');
 d.setUTCMonth(d.getUTCMonth()+delta);
 const next=d.toISOString().slice(0,7);
 return next<'2000-01'||next>'2100-12'?month:next;
}
export function calendarDays(month:string){
 const start=new Date(month+'-01T00:00:00Z');
 const last=new Date(Date.UTC(start.getUTCFullYear(),start.getUTCMonth()+1,0));
 return Array<string>((start.getUTCDay()+6)%7).fill('').concat(
  Array.from({length:last.getUTCDate()},(_,i)=>month+'-'+String(i+1).padStart(2,'0')));
}
export function flagList(value:string|null):string[]{
 try{
  const data=JSON.parse(value||'[]');
  if(Array.isArray(data)&&data.every(workUuid))return Array.from(new Set<string>(data)).slice(0,100);
 }catch{}
 return [];
}

/** Identify references locally. Only validated identifiers enter the fixed public URL templates. */
export function researchLinks(text:string){
 const links=new Map<string,string>();
 const pattern=/\b(?:NCT(\d{8})|PMID\s*:?\s*([1-9]\d{0,8})|PMC([1-9]\d{0,8}))\b/gi;
 for(const [,trial,pubmed,article] of text.matchAll(pattern)){
  if(trial&&trial!=='00000000')links.set('ClinicalTrials.gov · NCT'+trial,'https://clinicaltrials.gov/study/NCT'+trial);
  if(pubmed)links.set('PubMed · '+pubmed,'https://pubmed.ncbi.nlm.nih.gov/'+pubmed+'/');
  if(article)links.set('PubMed Central · PMC'+article,'https://pmc.ncbi.nlm.nih.gov/articles/PMC'+article+'/');
 }
 return Array.from(links,([label,href])=>({label,href}));
}
