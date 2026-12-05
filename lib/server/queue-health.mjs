// Aggregate operational diagnostics only. Never include customer IDs or payloads.
export const queueKinds=['sources','connectors','automations','deliveries'];
export const DEFAULT_QUEUE_LAG_MS=60*60*1000;
export const EXPIRED_LEASE_GRACE_MS=5*60*1000;
const fields=['ready','scheduled','running','expired','dead','oldestReadyAgeMs','oldestExpiredAgeMs'];

export function assessQueueHealth(rows,enabled,now=new Date(),maxLagMs=DEFAULT_QUEUE_LAG_MS){
 if(!Array.isArray(rows)||rows.length!==queueKinds.length||
    !Number.isSafeInteger(maxLagMs)||maxLagMs<1000||maxLagMs>86400000||
    !Number.isFinite(now.getTime()))throw Error('INVALID_QUEUE_OBSERVATION');
 const queues=queueKinds.map(kind=>{
  const matches=rows.filter(row=>row?.kind===kind);
  if(matches.length!==1||typeof enabled?.[kind]!=='boolean')throw Error('INVALID_QUEUE_OBSERVATION');
  const row=matches[0],metrics={};
  for(const field of fields){
   const raw=row[field];
   if(typeof raw!=='number'&&typeof raw!=='bigint')throw Error('INVALID_QUEUE_METRIC');
   const value=Number(raw);
   if(!Number.isSafeInteger(value)||value<0)throw Error('INVALID_QUEUE_METRIC');
   metrics[field]=value;
  }
  if((metrics.ready===0&&metrics.oldestReadyAgeMs!==0)||
     (metrics.expired===0&&metrics.oldestExpiredAgeMs!==0))
   throw Error('INVALID_QUEUE_METRIC');
  const issues=[];
  if(metrics.dead>0)issues.push('DEAD_LETTERS');
  if(metrics.expired>0&&metrics.oldestExpiredAgeMs>=EXPIRED_LEASE_GRACE_MS)issues.push('LEASE_RECOVERY_OVERDUE');
  if(metrics.ready>0&&metrics.oldestReadyAgeMs>=maxLagMs)issues.push('QUEUE_LATENCY_BREACH');
  return {kind,enabled:enabled[kind],state:!enabled[kind]?'disabled':issues.length?'degraded':
   metrics.ready>0||metrics.expired>0?'backlog':'current',...metrics,issues};
 });
 const active=queues.filter(q=>q.enabled);
 const state=!active.length?'inactive':active.some(q=>q.state==='degraded')?'degraded':
  active.some(q=>q.state==='backlog')?'backlog':'current';
 return {ok:state==='current'||state==='backlog',state,observedAt:now.toISOString(),maxLagMs,
  leaseGraceMs:EXPIRED_LEASE_GRACE_MS,queues};
}
