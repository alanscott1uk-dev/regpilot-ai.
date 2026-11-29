import {z} from 'zod';
type Rule={field:string;label:string;type:'true'|'false'|'recent'|'until'|'present'|'separate'|'ordered'|'minimum';minimum?:number;days?:number;other?:string};
const yes=(field:string,label:string):Rule=>({field,label,type:'true'});
const recent=(field:string,label:string,days:number):Rule=>({field,label,type:'recent',days});
const until=(field:string,label:string):Rule=>({field,label,type:'until'});
export const profiles:Record<string,{name:string;rules:Rule[]}>={
 identity:{name:'Identity and access',rules:[yes('mfaEnabled','MFA enabled'),{field:'orphaned',label:'Account has an assigned identity',type:'false'},recent('accessReviewedAt','Access reviewed within 90 days',90)]},
 endpoint:{name:'Managed devices',rules:[yes('encrypted','Device encrypted'),yes('supported','Operating system supported'),recent('lastSeenAt','Device reported within 7 days',7)]},
 recovery:{name:'Backup and recovery',rules:[yes('encrypted','Backup encrypted'),recent('lastBackupAt','Successful backup within 48 hours',2),recent('restoredAt','Restore tested within 90 days',90)]},
 calibration:{name:'Calibration inventory',rules:[{field:'certificateId',label:'Calibration certificate referenced',type:'present'},until('validUntil','Calibration remains in date'),yes('inRange','Source reports an in-range sample'),recent('sampledAt','Reading received within 24 hours',1)]},
 laboratory:{name:'Quality decisions',rules:[yes('approved','Source records an approved decision'),yes('authorisedReviewer','Source confirms reviewer authority'),{field:'reviewerId',other:'authorId',type:'separate',label:'Reviewer differs from author'},{field:'decidedAt',other:'modifiedAt',type:'ordered',label:'Decision covers the current revision'}]},
 changeApproval:{name:'Production change approval',rules:[yes('approved','Change was approved'),{field:'approverId',other:'authorId',type:'separate',label:'Approver is independent of the change author'},{field:'deployedAt',other:'approvedAt',type:'ordered',label:'Deployment followed approval'}]},
 supplierPayment:{name:'Supplier payment authorisation',rules:[yes('verified','Payment details independently verified'),{field:'approverId',other:'requesterId',type:'separate',label:'Request and approval have separate owners'},{field:'paidAt',other:'approvedAt',type:'ordered',label:'Payment followed approval'}]},
 equipment:{name:'Equipment qualification',rules:[yes('qualified','Equipment is qualified for use'),until('qualificationExpiresAt','Qualification remains in date'),{field:'reviewerId',other:'operatorId',type:'separate',label:'Qualification has an independent reviewer'}]},
 auditLogging:{name:'Audit logging and retention',rules:[yes('loggingEnabled','Audit logging enabled'),{field:'retentionDays',label:'Configured retention is at least 90 days',type:'minimum',minimum:90},recent('lastEventAt','Latest logged event within 24 hours',1)]},
 accessGrant:{name:'Privileged access authorisation',rules:[yes('approved','Privileged grant approved'),{field:'approverId',other:'granteeId',type:'separate',label:'Approver differs from the grantee'},until('expiresAt','Grant end date has not passed'),recent('accessReviewedAt','Grant reviewed within 90 days',90)]},
 controlledDocument:{name:'Controlled document release',rules:[yes('effective','Document marked effective'),{field:'approverId',other:'authorId',type:'separate',label:'Approver differs from author'},{field:'approvedAt',other:'modifiedAt',type:'ordered',label:'Approval covers the recorded revision'},{field:'effectiveFrom',other:'approvedAt',type:'ordered',label:'Effective date follows approval'}]},
 training:{name:'Staff competence',rules:[yes('completed','Training completed'),yes('assessed','Competence assessment recorded'),until('expiresAt','Qualification remains in date')]}
};
export const profileFields=(profile:string)=>[...new Set((profiles[profile]?.rules??[]).flatMap(rule=>rule.other?[rule.field,rule.other]:[rule.field]))];
const path=z.string().max(150).regex(/^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*){0,4}$/).refine(v=>v.split('.').every(k=>!['constructor','prototype','__proto__'].includes(k)));
export const resourceProfile=z.enum(['identity','endpoint','recovery','calibration','laboratory','training','changeApproval','supplierPayment','equipment','auditLogging','accessGrant','controlledDocument']);
export const resourcePolicy=z.object({profile:resourceProfile,mapping:z.record(z.string().max(40),path)}).strict().refine(p=>{
 const fields=profileFields(p.profile);return Object.keys(p.mapping).length===fields.length&&fields.every(k=>Object.hasOwn(p.mapping,k))&&new Set(Object.values(p.mapping)).size===fields.length;
},'Map every field to a distinct source field');
export type ResourcePolicy=z.infer<typeof resourcePolicy>;

/** Only return recognised schema paths. Dynamic dictionary keys can be customer identifiers. */
export function suggestResourceFields(rows:unknown[],profile:ResourcePolicy['profile']){
 const fields=profileFields(profile),paths=new Map(fields.map(f=>[f,new Set<string>()]));
 const normal=(field:string)=>field.replaceAll('_','').toLowerCase();
 const byName=new Map(fields.map(field=>[normal(field),field]));
 const groups=new Set(['settings','security','attributes','properties','data','device','account','user','backup','calibration','payment','training','quality','approval','record','metadata','source','disk']);
 function inspect(value:unknown,prefix:string,depth:number){
  if(!value||typeof value!=='object'||Array.isArray(value))return;
  for(const [key,item] of Object.entries(value)){
   if(!/^[a-zA-Z][a-zA-Z0-9_]{0,49}$/.test(key))continue;
   const name=normal(key),path=prefix+key,match=byName.get(name);
   if(match&&path.length<=150&&(typeof item==='boolean'||typeof item==='string'||typeof item==='number'&&Number.isFinite(item)))paths.get(match)!.add(path);
   if(depth<4&&groups.has(name))inspect(item,path+'.',depth+1);
  }
 }
 for(const row of rows.slice(0,100))inspect(row,'',0);
 const mapping:Record<string,string>={};
 for(const [field,candidates] of paths)if(candidates.size===1)mapping[field]=[...candidates][0];
 return mapping;
}
export type RuleState='PASS'|'FAIL'|'UNKNOWN';
function read(row:unknown,path:string){
 let current=row;
 for(const part of path.split('.')){
  if(!current||typeof current!=='object'||Array.isArray(current)||!Object.hasOwn(current,part))return undefined;
  current=(current as Record<string,unknown>)[part];
 }
 return current;
}
function instant(value:unknown){return z.iso.datetime({offset:true}).safeParse(value).success?Date.parse(value as string):NaN;}
export function evaluateResource(row:unknown,policy:ResourcePolicy,now:number):RuleState[]{
 return profiles[policy.profile].rules.map(rule=>{
  const value=read(row,policy.mapping[rule.field]),other=rule.other?read(row,policy.mapping[rule.other]):null;
  let result:boolean|undefined;
  if(rule.type==='true'||rule.type==='false'){if(typeof value==='boolean')result=value===(rule.type==='true');}
  if(rule.type==='minimum'&&typeof value==='number'&&Number.isSafeInteger(value)&&value>=0)result=value>=rule.minimum!;
  if(rule.type==='present'&&typeof value==='string')result=value.trim().length>0;
  if(rule.type==='separate'&&typeof value==='string'&&typeof other==='string'&&value.trim()&&other.trim())result=value.trim()!==other.trim();
  if(rule.type==='until'&&Number.isFinite(instant(value)))result=instant(value)>now;
  if(rule.type==='recent'&&Number.isFinite(instant(value)))result=instant(value)<=now&&now-instant(value)<=rule.days!*86400000;
  if(rule.type==='ordered'&&Number.isFinite(instant(value))&&Number.isFinite(instant(other)))result=instant(value)>=instant(other)&&instant(value)<=now;
  return result===undefined?'UNKNOWN':result?'PASS':'FAIL';
 });
}
