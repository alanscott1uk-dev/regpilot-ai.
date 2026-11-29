type Check = {id:string; status:string};
type Read = {id:string; at:string; version:number; mode:string; checks:Check[]};

export function sameKnownChecks(left:Check[], right:Check[]) {
 const ids=new Set(left.map(check=>check.id));
 return left.length>0 && left.length===right.length && ids.size===left.length &&
  new Set(right.map(check=>check.id)).size===right.length &&
  left.every(check=>check.status!=='UNKNOWN') && right.every(check=>check.status!=='UNKNOWN' && ids.has(check.id));
}

export function scheduledEvidence(reads:Read[], version:number, intervalHours:number, now:number) {
 const unique=new Map<string,Read>();
 for(const read of reads)if(read.mode==='SCHEDULED' && read.version===version)unique.set(read.id,read);
 const scheduled=[...unique.values()].sort((a,b)=>Date.parse(b.at)-Date.parse(a.at));
 const latest=scheduled[0], interval=intervalHours*3600000;
 const complete=scheduled.filter(read=>read.checks.length && read.checks.every(c=>c.status!=='UNKNOWN'));
 let pair:{older:string;newer:string}|null=null;
 if(latest && interval>0){
  const age=now-Date.parse(latest.at);
  if(age>=0 && age<interval){
   const previous=scheduled.slice(1).find(read=>{
    const gap=Date.parse(latest.at)-Date.parse(read.at);
    return gap>=interval-1000 && gap<=interval+30*60000 && sameKnownChecks(latest.checks,read.checks);
   });
   if(previous)pair={older:previous.id,newer:latest.id};
  }
 }
 return {scheduledReads:complete.length,latestScheduledAt:latest?.at??null,cadenceReceipts:pair,cadence:pair!==null};
}

export function hostedReadRecovery(reads:Read[],failures:{id:string;at:string;version:number;code:string}[],
 rotations:{before:number;after:number;at:Date}[],version:number){
 const ordered=[...reads].sort((a,b)=>Date.parse(a.at)-Date.parse(b.at));
 return rotations.filter(rotation=>rotation.after===version).flatMap(rotation=>{
  const rotatedAt=rotation.at.getTime();
  const incident=failures.filter(f=>f.version===rotation.before && f.code==='CREDENTIAL_REJECTED' && Date.parse(f.at)<=rotatedAt)
   .sort((a,b)=>Date.parse(b.at)-Date.parse(a.at))[0];
  if(!incident)return [];
  const rejectedAt=Date.parse(incident.at);
  const before=ordered.filter(r=>r.version===rotation.before && Date.parse(r.at)<rejectedAt).at(-1);
  const resumed=ordered.find(r=>r.version===rotation.after && Date.parse(r.at)>rotatedAt);
  if(!before||!resumed)return [];
  // A successful read on the old grant after rejection already ended this incident.
  if(ordered.some(r=>r.version===rotation.before && Date.parse(r.at)>=rejectedAt && Date.parse(r.at)<=rotatedAt))return [];
  return [{before:before.id,failure:incident.id,rejectedAt:incident.at,replacedAt:rotation.at.toISOString(),
   after:resumed.id,resumedAt:resumed.at,mode:resumed.mode,unknown:resumed.checks.filter(c=>c.status==='UNKNOWN').length}];
 });
}

/** Compare adjacent scheduled observations from the same configuration within the retained history. */
export function scheduledCheckChanges(reads:Read[], version:number) {
 const ordered=[...new Map(reads.filter(r=>r.version===version && r.mode==='SCHEDULED').map(r=>[r.id,r])).values()]
  .sort((a,b)=>Date.parse(a.at)-Date.parse(b.at));
 const times=new Set<number>(), ambiguous=new Set<number>();
 for(const read of ordered){
  const time=Date.parse(read.at);
  if(times.has(time))ambiguous.add(time);
  times.add(time);
 }
 const changes:{check:string;before:string;after:string;previousAt:string;at:string;previousReceipt:string;receipt:string}[]=[];
 for(let i=1;i<ordered.length;i++){
  const previous=ordered[i-1],current=ordered[i];
  if(ambiguous.has(Date.parse(previous.at)) || ambiguous.has(Date.parse(current.at)))continue;
  const earlier=new Map(previous.checks.map(c=>[c.id,c.status]));
  const ids=new Set(current.checks.map(c=>c.id));
  if(earlier.size!==previous.checks.length || ids.size!==current.checks.length)continue;
  for(const check of current.checks){
   const before=earlier.get(check.id);
   if((before==='PASS' && check.status==='FAIL') || (before==='FAIL' && check.status==='PASS')){
    changes.push({check:check.id,before,after:check.status,previousAt:previous.at,at:current.at,previousReceipt:previous.id,receipt:current.id});
   }
  }
 }
 return changes.reverse();
}

export const monitoringGaps={
 product:'Identify a distinct monitored product',
 ownership:'Have a second administrator confirm customer ownership',
 current:'Collect a current qualifying source reading',
 repeat:'Retain two qualifying reads an interval apart',
 cadence:'Collect two scheduled readings on cadence for the same checks',
 rotation:'Verify reads on both sides of credential replacement',
 recovery:'Verify recovery from a recorded credential rejection',
 inference:'Record a successful generation with the linked account'
} as const;
export type MonitoringGap=keyof typeof monitoringGaps;
export function missingMonitoringEvidence(input:{
 productKey:string|null;category:string;current:boolean;repeat:boolean;rotated:boolean;cadence:boolean;recovered:boolean;inference:boolean|null
}):MonitoringGap[]{
 const requirements:Record<MonitoringGap,boolean>={
  product:!!input.productKey,ownership:input.category==='CUSTOMER',current:input.current,repeat:input.repeat,
  cadence:input.cadence,rotation:input.rotated,recovery:input.recovered,inference:input.inference!==false
 };
 return (Object.keys(requirements) as MonitoringGap[]).filter(key=>!requirements[key]);
}
