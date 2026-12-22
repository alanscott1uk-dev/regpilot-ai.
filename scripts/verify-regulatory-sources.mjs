/** Independent external probe. Runs in GitHub Actions, not in the web application. */
import {mkdir,writeFile,readFile,stat} from "node:fs/promises";
import {createHash} from "node:crypto";
import {compareProbeHistory} from "../lib/regulatory/probe-history.mjs";
import {REGULATORY_SOURCES,officialSourceUrl,publicationIsWithdrawn} from "../lib/regulatory-sources.mjs";
import * as sourceModule from "../lib/server/ai-sources.ts";
const loadPublication=sourceModule.loadPublication||sourceModule.default?.loadPublication;
if(typeof loadPublication!=="function")throw Error("Official publication loader unavailable");

const results=new Array(REGULATORY_SOURCES.length),checkedAt=new Date().toISOString();
let cursor=0;
async function worker(){
 while(cursor<REGULATORY_SOURCES.length){
  const index=cursor++,source=REGULATORY_SOURCES[index];
  const record={id:source.id,url:officialSourceUrl(source),agency:source.agency,provider:source.provider||"GOV_UK_CONTENT_API",
   checkedAt,state:"unavailable",textHash:null,characters:0,reason:null};
  if(source.refreshMode==="manual"){
   results[index]={...record,state:"manual-refresh",checkedAt:null};
   continue;
  }
  try{
   const doc=await loadPublication(source,details=>{
    record.detailsHash=createHash("sha256").update(JSON.stringify(details)).digest("hex");
   });
   if(doc.id!==source.id||typeof doc.text!=="string"||doc.text.length<80||!doc.url.startsWith("https://"))
    throw Error("Publication identity, URL or body was not verified");
   record.captureMethod=record.detailsHash?'content-api':'published-html';
   record.state="text-retrieved";
   record.textHash=createHash("sha256").update(doc.text).digest("hex");
   record.characters=doc.text.length;
  }catch(e){
   // Error text is not returned or stored: providers may leak headers or tokens.
   record.reason=e?.name==="SourceUnavailable"?"source-or-parser-unavailable":"fetch-or-extraction-failed";
   if(e?.name==="SourceUnavailable"&&typeof e.reasonCode==="string"&&/^[A-Z_0-9]{1,50}$/.test(e.reasonCode))record.reasonCode=e.reasonCode;
   if(Number.isInteger(e?.httpStatus)&&e.httpStatus>=100&&e.httpStatus<=599)record.httpStatus=e.httpStatus;
   if(index<3 && e?.name==="SourceUnavailable")record.safeLoaderReason=String(e.message).slice(0,120);
   if(index<3 && source.provider!=="OFFICIAL_WEB"){
    try{
      const probe=await fetch("https://www.gov.uk"+source.path,{method:"GET",redirect:"error",signal:AbortSignal.timeout(7000),headers:{accept:"text/html"}});
      record.htmlProbeStatus=probe.status;
      record.htmlProbeType=probe.headers.get("content-type")?.split(";")[0]||"unknown";
      await probe.body?.cancel();
    }catch{record.htmlProbeStatus="network-unavailable";}
    try{
      const r=await fetch("https://www.gov.uk/api/content"+source.path,{method:"GET",redirect:"error",signal:AbortSignal.timeout(7000)});
      const body=r.ok?await r.json():null;
      record.govApiDiagnostics={status:r.status,basePath:typeof body?.base_path==="string"?body.base_path.slice(0,170):null,
        kind:typeof body?.document_type==="string"?body.document_type:null,withdrawn:publicationIsWithdrawn(body),withdrawalKeys:body?.withdrawn_notice&&typeof body.withdrawn_notice==="object"?Object.keys(body.withdrawn_notice).slice(0,8):null,withdrawnAt:typeof body?.withdrawn_notice?.withdrawn_at==="string"?body.withdrawn_notice.withdrawn_at.slice(0,32):null,
        titleMatch:typeof body?.title==="string"?body.title.toLowerCase().includes(source.title.toLowerCase()):null};
    }catch{record.govApiDiagnostics={status:"failed"};}
   }
  }
  results[index]=record;
 }
}
await Promise.all(Array.from({length:3},()=>worker()));
const success=results.filter(x=>x.state==="text-retrieved").length,total=results.length;
const manual=results.filter(row=>row.state==="manual-refresh"),automatic=total-manual.length,unavailableCount=automatic-success;
const report={commit:process.env.REGPILOT_VERIFIED_CODE_SHA||process.env.GITHUB_SHA||null,runId:process.env.GITHUB_RUN_ID||null,format:"regpilot-official-source-probe-v1",checkedAt,total,textRetrieved:success,
 automatic,automaticCoveragePercent:automatic?Math.round(success/automatic*100):null,manualRefresh:manual.length,unavailable:unavailableCount,coveragePercent:Math.round(success/total*100),limitations:[
 "These are point-in-time public HTTP retrieval checks, not proof of legal change, coverage completeness or correct applicability.",
 "Official pages that cannot be extracted are classified unavailable and must not be reported as checked.",
 "Linked documents, PDF attachments, guidance chapter links and legal effective dates are not recursively extracted."
],results};
await mkdir("artifacts",{recursive:true});
await writeFile("artifacts/official-source-probe.json",JSON.stringify(report,null,2)+"\n",{mode:0o600});
let previous=null;
try{if((await stat("artifacts/source-history.json")).size<1_000_000)previous=JSON.parse(await readFile("artifacts/source-history.json","utf8"));}catch{}
const {history,comparison}=compareProbeHistory(results,previous,checkedAt);
await writeFile("artifacts/source-history.json",JSON.stringify(history,null,2)+"\n",{mode:0o600});
await writeFile("artifacts/source-changes.json",JSON.stringify(comparison,null,2)+"\n",{mode:0o600});
console.log("Compared with last good captures:",comparison.counts);
const uncertain=comparison.changes.filter(r=>r.state==='CAPTURE_CHANGED'||r.state==='DETAILS_CHANGED');
if(uncertain.length)console.log('Inspect capture format or publisher fields before inferring content changes:',uncertain.map(x=>x.id));

console.log("Official source probe:",success,"text bodies retrieved,",unavailableCount,"unavailable of",automatic,"automatic sources;",manual.length,"manual refresh");
console.log("Unavailable source diagnostics:",results.filter(x=>x.state==="unavailable").map(x=>({id:x.id,agency:x.agency,reason:x.reasonCode||x.reason,httpStatus:x.httpStatus||null})));
console.log("Coverage by regulator:",[...new Set(results.map(x=>x.agency))].map(agency=>({agency,retrieved:results.filter(x=>x.agency===agency&&x.state==="text-retrieved").length,automatic:results.filter(x=>x.agency===agency&&x.state!=="manual-refresh").length,manual:manual.filter(x=>x.agency===agency).length})));
console.log("Official HTML fallback diagnostics (non-sensitive):",results.slice(0,3).map(x=>({id:x.id,htmlProbeStatus:x.htmlProbeStatus||"not-run",htmlProbeType:x.htmlProbeType||"not-run",safeLoaderReason:x.safeLoaderReason||"not-recorded",govApiDiagnostics:x.govApiDiagnostics||null})));
if(process.env.GITHUB_STEP_SUMMARY){
 const unavailable=results.filter(row=>row.state==="unavailable");
 const lines=[
  "## UK official regulatory coverage probe","",
  "**"+success+"/"+automatic+"** automatic publication texts retrieved on "+checkedAt+". Catalogue size: "+total+".",
  ...manual.map(row=>"Manual refresh: ["+row.agency+" · "+row.id+"]("+row.url+")."),
  "Comparison counts: "+JSON.stringify(comparison.counts)+".",
  ...uncertain.map(x=>"Review publisher representation for "+x.id+" ("+x.state+")."),
 ];
 if(unavailable.length){
  lines.push("","### Publications requiring review","","| Official publication | Retrieval result |","| --- | --- |");
  for(const row of unavailable){
   const reason=row.reasonCode??row.reason;
   lines.push("| ["+row.agency+" · "+row.id+"]("+row.url+") | "+reason+(row.httpStatus?" (HTTP "+row.httpStatus+")":"")+" |");
  }
 }
 await writeFile(process.env.GITHUB_STEP_SUMMARY,"\n"+lines.join("\n")+"\n",{flag:"a"});
}
// Failure makes degradation visible in the independent job rather than claiming coverage.
if(unavailableCount>0)process.exitCode=1;
