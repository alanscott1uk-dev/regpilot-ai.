import {loadOfficialWeb,OfficialWebUnavailable} from "./official-web-source";
import {loadGovUkHtml} from "./govuk-html-source";
import {REGULATORY_SOURCES,normaliseContent,publicationIsWithdrawn} from "../regulatory-sources.mjs";
import {CollectionError} from '../connectors/collection-error';
import {resilientGet} from '../connectors/resilient-http';
import {boundedPublicJson} from "./publication-catalogue";
import type {RegulatorySource} from "../regulatory-sources.mjs";
import {extractGovBody} from "../ai/security.mjs";
export class SourceUnavailable extends Error {constructor(message:string,readonly reasonCode="SOURCE_UNAVAILABLE",readonly httpStatus?:number){super(message);this.name="SourceUnavailable"}}
export async function loadOfficialSource(sourceId:string){
 if(!sourceId)return null;
 const source=REGULATORY_SOURCES.find(s=>s.id===sourceId);
 if(!source)throw new SourceUnavailable("Unknown official source ID");
 return loadPublication(source);
}
// Bound each attempt as well as the complete retry sequence. The shared reader
// honours server delays and rejects a different origin or response identity.
export async function readGovContent(path:string,fetcher:typeof fetch=fetch){
 if(!/^\/[a-z0-9][a-z0-9/-]{0,448}$/.test(path)||path.includes('//')||path.endsWith('/'))
  throw new SourceUnavailable('Unrecognised official path','INVALID_PATH');
 const timed:typeof fetch=(url,init)=>{
  const limit=AbortSignal.timeout(9000);
  return fetcher(url,{...init,signal:init?.signal?AbortSignal.any([limit,init.signal]):limit});
 };
 const read=resilientGet(timed,'https://www.gov.uk',{accept:'application/json'},{timeoutMs:24000,maxRequests:3});
 return boundedPublicJson('https://www.gov.uk/api/content'+path,async url=>{
  const result=await read(String(url));
  if([401,403].includes(result.status)||result.headers.get('cf-mitigated')==='challenge'||
    ['challenge','captcha'].includes(result.headers.get('x-amzn-waf-action')||'')){
   await result.body?.cancel().catch(()=>{});
   throw new SourceUnavailable('Publisher requires a manual access check','PUBLISHER_CHALLENGE',result.status);
  }
  return result;
 });
}
export async function loadPublication(source:RegulatorySource,observeDetails?:(details:unknown)=>void){
 if(REGULATORY_SOURCES.some(s=>s.id===source.id&&s.refreshMode==="manual"))throw new SourceUnavailable("Open this publication at the publisher for manual review","MANUAL_REFRESH");
 if(source.provider==="OFFICIAL_WEB"){try{return await loadOfficialWeb(source);}catch(error){throw new SourceUnavailable("Official page unavailable or changed; inspect the original",error instanceof OfficialWebUnavailable?error.reasonCode:"FETCH_OR_EXTRACTION_FAILED",error instanceof OfficialWebUnavailable?error.httpStatus:undefined);}}
 let raw:any;
 try{raw=await readGovContent(source.path);}catch(error){
  if(error instanceof SourceUnavailable)throw error;
  if(error instanceof CollectionError&&error.code!=='PROVIDER_UNAVAILABLE')
   throw new SourceUnavailable('Publication retrieval deferred or blocked',error.code);
  // The authenticated identity of the article is checked again against a fixed
  // official host and H1. HTML can have different navigation/markup and must fail
  // closed rather than silently substituting an unrelated or withdrawn page.
  try{return await loadGovUkHtml(source);}
  catch{throw new SourceUnavailable("Official source API and verified HTML fallback are unavailable");}
 }
 if(raw?.document_type==="redirect"||publicationIsWithdrawn(raw))throw new SourceUnavailable("Publication explicitly redirected or withdrawn; inspect the original");
 if(raw?.base_path!==source.path){
  // A Content API mismatch cannot be accepted as a published version. A separate
  // full HTML identity check at the fixed original URL can establish a safe body,
  // but never automatically approves the document's legal effect.
  try{return await loadGovUkHtml(source);}
  catch{throw new SourceUnavailable("GOV.UK publication identity is not verifiable in API or HTML");}
 }
 let meta;
 try{meta=normaliseContent(source,raw)}catch{throw new SourceUnavailable("Official source data invalid")}
 const text=extractGovBody(raw,source.preserveParagraphs);
 if(text.length<80){
  // Some GOV.UK content items expose metadata or navigation without a useful body.
  // This is NOT proof the source is missing: try the exact official published HTML.
  try{return await loadGovUkHtml(source);}
  catch{throw new SourceUnavailable("Publication body could not be verified through API or HTML");}
 }
 // The monitoring probe can fingerprint changes outside the bounded AI excerpt.
 // Nothing from the full response is added to the workspace document.
 if(typeof observeDetails==='function')observeDetails(raw.details??null);
 return {id:source.id,title:meta.title,url:meta.url,updatedAt:meta.updatedAt,revisionAt:meta.revisionAt,text};
}
