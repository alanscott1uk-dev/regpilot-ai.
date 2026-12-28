export type MicrosoftSetup={tenant:string;client:string;drive?:string;host?:string};
export type Kind='mail'|'events'|'files';
export type OfficeView=Kind|'flagged';
export type OfficeItem={kind:Kind;name:string;date:string;url:string;key:string;flagDate?:string};
const label={mail:'Mail.ReadBasic',events:'Calendars.ReadBasic',files:'Files.Read'};
export function graphRead(view:OfficeView,config:MicrosoftSetup,now=new Date()){
 const kind=view==='flagged'?'mail':view;
 const path=kind==='mail'?'me/mailFolders/inbox/messages':kind==='events'?'me/calendarView':
  'drives/'+encodeURIComponent(config.drive||'')+'/root/children';
 if(kind==='files'&&(!config.host||!config.drive))throw Error('A SharePoint library has not been configured.');
 const url=new URL('https://graph.microsoft.com/v1.0/'+path);
 url.searchParams.set('$top','25');
 url.searchParams.set('$select',kind==='mail'?'id,subject,receivedDateTime,webLink':kind==='events'?'id,subject,start,webLink':'id,name,webUrl,lastModifiedDateTime,file');
 if(view==='flagged'){
  url.searchParams.set('$filter',"flag/flagStatus eq 'flagged'");
  url.searchParams.set('$select','id,subject,receivedDateTime,webLink,flag');
 }else if(kind==='mail')url.searchParams.set('$orderby','receivedDateTime desc');
 if(kind==='events'){
  url.searchParams.set('startDateTime',now.toISOString());
  url.searchParams.set('endDateTime',new Date(+now+14*86400000).toISOString());
  url.searchParams.set('$orderby','start/dateTime');
 }
 return {url:url.href,scope:'https://graph.microsoft.com/'+label[kind]};
}

const text=(x:unknown)=>typeof x==='string'?x:'';
const clean=(s:string)=>s.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,' ').trim();
export function validOfficeLink(kind:Kind,url:string,host?:string){
 try{
  const u=new URL(url);
  if(u.protocol!=='https:'||u.port||u.username||u.password||url.length>2048)return false;
  return kind==='files'?u.hostname===host&&/^[a-z0-9-]+\.sharepoint\.com$/.test(u.hostname)&&!u.search&&!u.hash&&!u.pathname.startsWith('/:'):
    ['outlook.office.com','outlook.office365.com','outlook.cloud.microsoft'].includes(u.hostname);
 }catch{return false;}
}
export async function digestId(value:string){
 const bytes=new TextEncoder().encode(value);
 return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');
}
// Preserve the calendar day Microsoft returns. Never infer a statutory deadline.
function suggestedDay(value:unknown){
 const raw=text(value),day=raw.slice(0,10);
 if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z?$/.test(raw)||day<'2000-01-01'||day>'2100-12-31')return '';
 const date=new Date(raw.replace(/Z?$/,'Z'));
 return Number.isFinite(+date)&&date.toISOString().slice(0,10)===day?day:'';
}
export async function officeItems(view:OfficeView,setup:MicrosoftSetup,data:unknown){
 const kind=view==='flagged'?'mail':view;
 if(!data||typeof data!=='object'||!('value' in data)||!Array.isArray(data.value))throw Error('The Microsoft response was incomplete.');
 const items:OfficeItem[]=[];
 for(const raw of data.value.slice(0,25)){
  if(!raw||typeof raw!=='object'||!text(raw.id)||(kind==='files'&&!raw.file))continue;
  if(view==='flagged'&&raw.flag?.flagStatus!=='flagged')continue;
  const flagDate=view==='flagged'?suggestedDay(raw.flag.dueDateTime?.dateTime):'';
  const name=clean(text(kind==='files'?raw.name:raw.subject)).slice(0,160).replace(/[\ud800-\udbff]$/,'')||'Untitled item';
  const url=text(kind==='files'?raw.webUrl:raw.webLink);
  const date=text(kind==='mail'?raw.receivedDateTime:kind==='events'?raw.start?.dateTime:raw.lastModifiedDateTime);
  const key=await digestId(JSON.stringify([setup.tenant,kind,kind==='files'?setup.drive:'',raw.id]));
  if(!items.some(x=>x.key===key))items.push({kind,name,...(flagDate?{flagDate}:{}),date:/^\d{4}-\d\d-\d\dT/.test(date)?date.slice(0,16).replace('T',' '):'',url:validOfficeLink(kind,url,setup.host)?url:'',key});
 }
 return items;
}
export function chatDraft(email:string,taskUrl:string,purpose:'task'|'recheck'='task'){
 if(!/^[^\s,@;]+@[^\s,@;]+\.[^\s,@;]+$/.test(email))return null;
 const prompt=purpose==='recheck'?'Please review the connection and request a fresh check in RegPilot.':'Please review this RegPilot task.';
 return 'https://teams.microsoft.com/l/chat/0/0?'+new URLSearchParams({users:email,message:prompt+' Workspace access is required. '+taskUrl});
}

function fold(s:string){
 let out='',line='',n=0;const encoder=new TextEncoder();
 for(const char of s){
  const size=encoder.encode(char).length;
  if(n+size>75){out+=line+'\r\n';line=' ';n=1;}
  line+=char;n+=size;
 }
 return out+line;
}
export function taskCalendar(task:{id:string;title:string;dueDate:string;updatedAt:string},url:string){
 const day=task.dueDate.slice(0,10),next=new Date(Date.parse(day+'T00:00:00Z')+86400000);
 const escape=(s:string)=>clean(s).replace(/([\\,;])/g,'\\$1');
 return ['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//RegPilot//Desk//EN','BEGIN:VEVENT',
  'UID:'+clean(task.id)+'@desk.regpilot','DTSTAMP:'+new Date(task.updatedAt).toISOString().slice(0,19).replace(/[-:]/g,'')+'Z',
  'DTSTART;VALUE=DATE:'+day.replaceAll('-',''),'DTEND;VALUE=DATE:'+next.toISOString().slice(0,10).replaceAll('-',''),
  'SUMMARY:'+escape('Internal target · '+task.title),'DESCRIPTION:'+escape(url),'TRANSP:TRANSPARENT','END:VEVENT','END:VCALENDAR',''].map(fold).join('\r\n');
}
