/** Bounded independent background workflows. A failure in one must not silently suppress others. */
export async function executeScheduledTick(work){
 const kinds=["sources","connectors","controlReviews",...(work.automations?["automations"]:[]),...(work.deliveries?["deliveries"]:[]),...(work.policyReleases?["policyReleases"]:[]),...(work.myCsf?["myCsf"]:[])];
 const run=async kind=>work[kind]?await work[kind]():{processed:0,disabled:true};
 const collection=run("connectors");
 const results=await Promise.allSettled(kinds.map(kind=>{
  if(kind==="connectors")return collection;
  // Drain committed events in the same tick, including work left by a failed collection.
  if(kind==="automations")return collection.then(()=>run(kind),()=>run(kind));
  return run(kind);
 }));
 const attentionStates=new Set(["FAILED","ATTENTION","RETRY_SCHEDULED","INCOMPLETE","FOLLOW_UP","RECOVERY_BACKLOG","WORKER_DEFERRED","DELIVERY_FAILED","RELEASE_BLOCKED"]);
 const modules=Object.fromEntries(results.map((item,i)=>{
  if(item.status!=="fulfilled")return [kinds[i],{state:"failed",processed:0,attention:1}];
  const value=item.value||{},outcomes=Array.isArray(value.outcomes)?value.outcomes:[];
  const attention=outcomes.filter(s=>attentionStates.has(s)).length+
    (Number.isSafeInteger(value.attention)&&value.attention>0?value.attention:0);
  const state=value.disabled?"disabled":attention?"attention":value.limitReached||value.budgetExhausted||outcomes.some(s=>s==="PROVIDER_DEFERRED"||s==="DATABASE_BUSY"||s==="SOURCE_DEFERRED"||s==="ANALYSIS_DEFERRED")?"backlog":"completed";
  const timing={};
  if(kinds[i]==='connectors'||kinds[i]==='automations'){
   for(const key of ['elapsedMs','dispatches','peakInFlight','maxQueueLagMs',...(kinds[i]==='automations'?['reclaimed','maxClaimMs','maxAdmissionMs','maxQueryMs','lockDeferrals','poolDeferrals','statementDeferrals','deadlineDeferrals']:[])]){
    if(Number.isSafeInteger(value[key])&&value[key]>=0)timing[key]=value[key];
   }
  }
  return [kinds[i],{state,...timing,processed:Number.isSafeInteger(value.processed)?value.processed:0,
   outcomeCount:outcomes.length,attention}];
 }));
 return {ok:results.every(x=>x.status==="fulfilled")&&Object.values(modules).every(m=>m.state!=="attention"),modules};
}
export function validCronSecret(header,secret){
 if(typeof secret!=="string"||secret.length<32||secret.length>256||typeof header!=="string"||header.length>300)return false;
 const a=Buffer.from(header),b=Buffer.from("Bearer "+secret);
 return a.length===b.length&&requireConstantTimeEqual(a,b);
}
function requireConstantTimeEqual(a,b){
 // Caller checks equal lengths; compare every byte without timing-dependent branches.
 let diff=0;for(let i=0;i<a.length;i++)diff|=a[i]^b[i];return diff===0;
}
