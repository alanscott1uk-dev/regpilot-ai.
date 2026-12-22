// Start cohorts keep unfinished work visible in the week it entered the study.
const dayMs=86400000;
const london=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/London',year:'numeric',month:'2-digit',day:'2-digit'});
function isoDay(d:Date){return d.toISOString().slice(0,10);}
function shift(value:string,days:number){return isoDay(new Date(Date.parse(value+'T00:00:00Z')+days*dayMs));}
export function mondayOf(d:Date){
 const [day,month,year]=london.format(d).split('/');
 const local=[year,month,day].join('-');
 return shift(local,-((new Date(local).getUTCDay()+6)%7));
}
function midnight(value:string){
 // UK Monday midnights are unambiguous. Resolve each boundary separately across clock changes.
 const utc=Date.parse(value+'T00:00:00Z');
 const hour=Number(new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/London',hourCycle:'h23',hour:'2-digit'}).format(new Date(utc)));
 return new Date(utc-hour*3600000);
}
export function workWeek(monday:string){
 if(!/^20\d\d-\d\d-\d\d$/.test(monday)||!Number.isFinite(Date.parse(monday))||
   isoDay(new Date(monday))!==monday||new Date(monday).getUTCDay()!==1)throw Error('Choose a Monday.');
 const next=shift(monday,7);
 return {monday,previous:shift(monday,-7),next,sunday:shift(monday,6),from:midnight(monday),until:midnight(next)};
}
export type Outcome='running'|'paused'|'needsCount'|'review'|'approved'|'rejected'|'withdrawn'|'stale';
export type WeekEntry={taskId:string;title:string;status:Outcome;start:string;baselineSeconds:number;
 elapsedSeconds:number;baselineEdits:number;edits:number|null;receipt:string|null;category:string};
export const outcomeLabels:Record<Outcome,string>={running:'Timing',paused:'Paused',needsCount:'Add corrections',review:'Awaiting review',
 approved:'Reviewed',rejected:'Rejected',withdrawn:'Withdrawn',stale:'Recheck required'};
export function duration(seconds:number){
 const n=Math.round(Math.abs(seconds)),h=Math.floor(n/3600),m=Math.floor(n/60)%60,s=n%60;
 return (seconds<0?'−':'')+[h?h+'h':'',m?m+'m':'',s||!n?s+'s':''].filter(Boolean).join(' ');
}
export function summariseWeek(entries:WeekEntry[]){
 if(new Set(entries.map(r=>r.taskId)).size!==entries.length)throw Error('Duplicate measurement.');
 const reviewed=entries.filter(e=>e.status==='approved');
 const values=reviewed.map(r=>{
  if(!r.receipt||r.edits===null||![r.baselineSeconds,r.elapsedSeconds,r.baselineEdits,r.edits].every(n=>Number.isSafeInteger(n)&&n>=0)||
    !r.baselineSeconds||!r.elapsedSeconds)throw Error('Incomplete measurement.');
  return {baseline:r.baselineSeconds,elapsed:r.elapsedSeconds,corrections:r.edits-r.baselineEdits};
 });
 const baseline=values.reduce((sum,x)=>sum+x.baseline,0),elapsed=values.reduce((sum,x)=>sum+x.elapsed,0);
 const extra=values.filter(x=>x.corrections>0).length;
 const slower=values.filter(x=>x.elapsed>x.baseline).length;
 const pending=entries.filter(e=>['running','paused','needsCount','review'].includes(e.status)).length;
 const held=entries.length-reviewed.length-pending;
 const delta=reviewed.length?baseline-elapsed:null;
 // Gains on easy work never cancel an increase in corrections on another task.
 const reasons:string[]=[];
 if(!entries.length)reasons.push('No timed tasks started this week.');
 if(pending)reasons.push('Some tasks are unfinished or still need review.');
 if(held)reasons.push('Some comparisons were rejected, withdrawn or need another check.');
 if(extra)reasons.push('At least one task needed more corrections.');
 return {total:entries.length,reviewed:reviewed.length,pending,held,baseline,elapsed,extra,slower,delta,
  edits:reviewed.reduce((sum,r)=>sum+r.edits!,0),baselineEdits:reviewed.reduce((sum,r)=>sum+r.baselineEdits,0),
  netSeconds:reasons.length?null:delta,reasons};
}
