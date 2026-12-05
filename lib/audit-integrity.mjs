import {createHash,timingSafeEqual} from 'node:crypto';

const DIGEST=/^[a-f0-9]{64}$/;
function stable(value){
 if(value===null||typeof value==='string'||typeof value==='boolean')return JSON.stringify(value);
 if(typeof value==='number'){if(!Number.isFinite(value))throw Error('UNSAFE_NUMBER');return JSON.stringify(value);}
 if(Array.isArray(value))return '['+value.map(stable).join(',')+']';
 if(value&&typeof value==='object'&&Object.getPrototypeOf(value)===Object.prototype){
  return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+stable(value[k])).join(',')+'}';
 }
 throw Error('UNSUPPORTED_VALUE');
}
function parsedDate(v){
 const iso=v instanceof Date?v.toISOString():v;
 if(typeof iso!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(iso)||!Number.isFinite(Date.parse(iso)))
  throw Error('INVALID_TIMESTAMP');
 return new Date(iso).toISOString();
}
/** Offline deterministic verification of an existing tenant's audit records.
 * Authenticity requires independently retained checkpoint hashes. */
export function calculateAuditCheckpoint(events,organizationId) {
 if(typeof organizationId!=='string'||!organizationId||!Array.isArray(events)||events.length>50000)
  throw Error('INVALID_CHECKPOINT_INPUT');
 let prev='0'.repeat(64),last=null;
 const ids=new Set();
 for(const event of events){
  if(!event||event.organizationId!==organizationId||typeof event.id!=='string'||!event.id||
    ids.has(event.id))throw Error('INVALID_AUDIT_IDENTITY');
  ids.add(event.id);
  const at=parsedDate(event.createdAt);
  if(last&& (at<last.at||at===last.at&&event.id<=last.id))throw Error('AUDIT_ORDER_VIOLATION');
  for(const key of ['action','entityType','entityId'])
   if(typeof event[key]!=='string'||!event[key])throw Error('INVALID_AUDIT_RECORD');
  if(event.actorId!==null&&event.actorId!==undefined&&typeof event.actorId!=='string')
   throw Error('INVALID_ACTOR_ID');
  const record={id:event.id,organizationId,actorId:event.actorId??null,
   action:event.action,entityType:event.entityType,entityId:event.entityId,
   details:event.details??null,createdAt:at};
  prev=createHash('sha256').update('regpilot-audit-v1\n'+prev+'\n'+stable(record),'utf8').digest('hex');
  last={at,id:event.id};
 }
 return {version:'regpilot-audit-v1',organizationId,eventCount:ids.size,lastEventId:last?.id??null,hash:prev};
}
export function verifyAuditCheckpoint(events,receipt){
 if(!receipt||receipt.version!=='regpilot-audit-v1'||!DIGEST.test(receipt.hash??''))return false;
 const computed=calculateAuditCheckpoint(events,receipt.organizationId);
 return computed.eventCount===receipt.eventCount&&computed.lastEventId===receipt.lastEventId&&
  timingSafeEqual(Buffer.from(computed.hash,'hex'),Buffer.from(receipt.hash,'hex'));
}
