import type {WorkFlow} from './work-hub.mjs';

export type DayItem={category?:string;id:string;title:string;assigneeId:string|null;dueDate:string;status:string;workflow:WorkFlow};

// Keep approval and completion authority in the verified server workflow.
export function guideStep(flow:WorkFlow,writable:boolean){
 if(!writable)return {step:'View only',hint:'You can read this task. Ask a workspace editor to make changes.'};
 if(flow.actor!=='you'||!flow.canAct){
  const review=flow.stage==='FILE_REVIEW'||flow.stage==='ASSESSMENT_REVIEW';
  return {step:'Waiting for review',hint:review?'A different administrator needs to review this. You can check its status.':'Ask an administrator to check the record before continuing.'};
 }
 switch(flow.stage){
  case 'EVIDENCE_REQUIRED':return {step:'Add a file',hint:'Attach a record of the work so a colleague can check it.',target:'task-upload'};
  case 'FILE_REVIEW':return {step:'Check the file',hint:'Read the file and decide whether to approve it or ask for changes.',target:'task-files'};
  case 'ASSESSMENT_REQUIRED':return {step:'Choose the evidence',hint:'Select reviewed files and highlight the parts that show what you did.'};
  case 'ASSESSMENT_REVIEW':return {step:'Check the decision',hint:'Compare the proposed decision with the original documents before you decide.'};
  case 'SOURCE_REVIEW':return {step:'Check the original',hint:'Read the original publication and check how it applies to your work.'};
  case 'READY_TO_COMPLETE':return {step:'Review and finish',hint:'Choose the supporting files and confirm what you did.',target:'task-completion'};
  case 'COMPLETION_CHECK':return {step:'Check what’s left',hint:'See what you still need before you can finish this task.',target:'task-completion'};
  default:return {step:flow.title,hint:flow.detail};
 }
}

export function dayItems(rows:DayItem[],actorId:string){
 // Personal results arrive in due-date order. Surface work the user can do first,
 // without dropping earlier handoffs from the list.
 const own=rows.filter(t=>t.assigneeId===actorId&&t.status!=='COMPLETE');
 const first=own.find(t=>t.workflow.actor==='you'&&t.workflow.canAct);
 return (first?[first,...own.filter(t=>t.id!==first.id)]:own).slice(0,3);
}
export function shiftDay(day:string,n:number){
 const date=new Date(day+'T00:00:00Z');
 date.setUTCDate(date.getUTCDate()+n);
 return date.toISOString().slice(0,10);
}
export function dueLabel(iso:string,today:string){
 const day=iso.slice(0,10);
 const formatted=new Date(day+'T00:00:00Z').toLocaleDateString('en-GB',{timeZone:'UTC',day:'numeric',month:'short',...(day.slice(0,4)!==today.slice(0,4)?{year:'numeric'}:{})});
 if(day<today)return 'Overdue · '+formatted;
 if(day===today)return 'Due today';
 return day===shiftDay(today,1)?'Due tomorrow':'Due '+formatted;
}

// A small local vocabulary routes questions to existing views. A match can open
// a view or a draft only. Every change still needs its ordinary confirmation.
const routes=[
 {key:'mine',label:'See my assignments',terms:'duties assigned assignments tasks work next today start need doing priorities'},
 {key:'office',label:'Turn an email into a task',terms:'email emails mail message flagged flags flag outlook inbox microsoft task tasks turn create convert make add from',write:true},
 {key:'upload',label:'Attach proof to a task',terms:'attach upload add evidence file files proof document documents pdf word record send show task',write:true},
 {key:'new',label:'Create a task',terms:'create new add make assign delegate give work task tasks colleague someone team reminder',write:true},
 {key:'overdue',label:'See overdue work',terms:'overdue past due late behind missed deadlines outstanding work tasks team'},
 {key:'review',label:'See what needs review',terms:'check checking approve review approvals approval decisions files waiting needs sign off pending'},
 {key:'files',label:'Find a file',terms:'locate search find files file evidence document documents proof saved stored'},
 {key:'monitor',label:'Check failed readings',terms:'control controls monitoring readings checks failed issues problems fix retest broken'},
 {key:'calendar',label:'Open the calendar',terms:'calendar dates due week schedule deadlines today upcoming tomorrow'}
] as const;
const ignore=new Set('how where what why do does is am can could would should i we me please need want the my a an to for it on in into with of show help you are'.split(' '));
export function findActions(query:string,writable:boolean){
 const words=query.toLowerCase().split(/[^a-z0-9]+/).filter(w=>w&&!ignore.has(w));
 if(!words.length)return [];
 return routes.filter(r=>{
  if(!writable&&'write' in r)return false;
  if(r.key==='office'&&!words.some(w=>['email','emails','mail','outlook','message','inbox','microsoft'].includes(w)))return false;
  if(r.key==='upload'&&!words.some(w=>['upload','attach','proof','file','files','pdf','word','document','documents','evidence'].includes(w)))return false;
  if(r.key==='new'&&!words.some(w=>['new','make','assign','delegate','give','create','add','reminder'].includes(w)))return false;
  return words.every(word=>r.terms.split(' ').some(term=>term.startsWith(word)));
 }).slice(0,4);
}
