import {hashValue,type Analysis,type Candidate} from '../regulatory/intelligence';
import {SEMANTIC_ENGINE_VERSION} from '../regulatory/semantic';
import type {Prisma} from '@prisma/client';
import {officialSourceUrl} from '../regulatory-sources.mjs';
import {sourceTextHash} from '../regulatory/source-fingerprint.mjs';
import {resolveWorkspaceSource} from './publication-catalogue';
import {compareDocuments} from '../regulatory/cross-check';

export async function crossPublication(tx:Prisma.TransactionClient,organizationId:string,sourceId:string,candidate:Candidate,profileVersion:number|null){
 // Select the latest version before checking review status. Never resurrect a superseded approval.
 const rows=await tx.$queryRaw<{id:string}[]>`
 SELECT id FROM (
  SELECT DISTINCT ON ("sourceId") id,"firstCapturedAt","sourceId" FROM "RegulatorySnapshot"
  WHERE "organizationId"=${organizationId}::uuid AND "sourceId"<>${sourceId}
  ORDER BY "sourceId","firstCapturedAt" DESC,id DESC
 ) latest ORDER BY "firstCapturedAt" DESC,id DESC LIMIT 17`;
 const docs=await tx.regulatorySnapshot.findMany({where:{organizationId,id:{in:rows.slice(0,16).map(r=>r.id)}},
   orderBy:[{firstCapturedAt:'desc'},{id:'desc'}]});
 const runs=profileVersion===null?[]:await tx.intelligenceRun.findMany({
  where:{organizationId,engineVersion:SEMANTIC_ENGINE_VERSION,profileVersion,snapshotId:{in:docs.map(d=>d.id)}},
  select:{snapshotId:true,result:true,resultHash:true}
 });
 const matches=[];
 const interpretations=[];
 let checked=0;
 for(const d of docs){
  if(d.reviewStatus!=='REVIEWED'||!d.reviewedAt||!d.reviewerId||d.reviewerId===d.capturedById||
    d.bodyText.length>20000||Date.now()-d.lastCheckedAt.getTime()>7*86400000||d.lastCheckedAt.getTime()>Date.now()+300000)continue;
  const source=await resolveWorkspaceSource(tx,organizationId,d.sourceId);
  if(!source||officialSourceUrl(source)!==d.url)continue;
  try{if(sourceTextHash(d.bodyText)!==d.contentHash)continue;}catch{continue;}
  checked++;
  const comparison=compareDocuments(candidate.quote,d.bodyText);
  // Compare only already-consented, grounded AI results for the same current business profile.
  const run=runs.find(r=>r.snapshotId===d.id);
  if(run&&hashValue(run.result)===run.resultHash){
   const analysis=run.result as unknown as Analysis;
   for(const other of analysis.candidates){
    const draft=other.interpretation;
    if(!draft||draft.meaningVerified!==false)continue;
    const shared=candidate.mappings.filter(m=>other.mappings.some(n=>n.id===m.id)).map(m=>m.title);
    const anchors=[other,...draft.conditions,...draft.exceptions,...draft.dates];
    if(!shared.length||anchors.some(a=>a.start<0||a.end>d.bodyText.length||d.bodyText.slice(a.start,a.end)!==a.quote))continue;
    interpretations.push({title:d.title,url:d.url,hash:d.contentHash,shared,
     subject:draft.subject,action:draft.action,quote:other.quote,start:other.start,end:other.end,
     different:other.language!==candidate.language,conditions:[...draft.conditions,...draft.exceptions].map(x=>x.quote)});
   }
  }
  if(comparison)matches.push({title:d.title,url:d.url,hash:d.contentHash,checkedAt:d.lastCheckedAt.toISOString(),...comparison});
 }
 matches.sort((a,b)=>Number(b.passages.some(p=>p.reasons.length))-Number(a.passages.some(p=>p.reasons.length))||
    b.passages[0].overlap-a.passages[0].overlap);
 interpretations.sort((a,b)=>Number(b.different)-Number(a.different)||b.shared.length-a.shared.length);
 return {interpretations:interpretations.slice(0,4),extraInterpretations:interpretations.length>4,checked,withheld:docs.length-checked,limited:rows.length>16,more:matches.length>5,matches:matches.slice(0,5)};
}
