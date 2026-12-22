import {workspaceSnapshot} from './workspace-snapshot';
import type {Prisma} from '@prisma/client';
import {crossPublication} from './cross-publication';
import {z} from 'zod';
import {officialSourceUrl} from '../regulatory-sources.mjs';
import {comparePassage,classifyPassage,languageSignals} from '../regulatory/passages';
import {hashValue,matchControls,evidenceReadiness,type Analysis} from '../regulatory/intelligence';
import {sourceTextHash} from '../regulatory/source-fingerprint.mjs';
import {IntelligenceError} from './workspace-error';
import {resolveWorkspaceSource} from './publication-catalogue';
import type {AuthorizedContext} from './authorization';
import {readMember} from './workspace-member';

function intact(text:string,hash:string){
  try{return text.length<=20000&&sourceTextHash(text)===hash;}catch{return false;}
}

// All evidence joins happen on the server. No workspace material goes to an AI provider.
export async function reviewImpact(ctx:AuthorizedContext,runId:string,key:string){
  if(!z.uuid().safeParse(runId).success||!/^[a-f0-9]{64}$/.test(key))throw new IntelligenceError('Choose a saved recommendation.');
  return workspaceSnapshot(ctx,async tx=>(await impactInTransaction(tx,ctx,runId,key)).impact);
}

export async function impactInTransaction(tx:Prisma.TransactionClient,ctx:AuthorizedContext,runId:string,key:string){
    await readMember(tx,ctx);
    const organizationId=ctx.organizationId;
    const run=await tx.intelligenceRun.findFirst({where:{id:runId,organizationId},include:{snapshot:true}});
    if(!run)throw new IntelligenceError('Analysis unavailable in this workspace.',404);
    const {snapshot:s}=run;
    const source=await resolveWorkspaceSource(tx,organizationId,s.sourceId);
    if(!source||officialSourceUrl(source)!==s.url||!intact(s.bodyText,s.contentHash)||hashValue(run.result)!==run.resultHash)
      throw new IntelligenceError('Source identity or saved analysis could not be verified.',409);
    const candidate=(run.result as unknown as Analysis).candidates.find(c=>c.key===key);
    if(!candidate||candidate.start<0||candidate.end>s.bodyText.length||s.bodyText.slice(candidate.start,candidate.end)!==candidate.quote)
      throw new IntelligenceError('The quotation could not be verified against this source.',409);
    const themes=[...new Set(candidate.mappings.map(m=>m.id))];
    const [previous,latest,profile,controls,existing]=await Promise.all([
      tx.regulatorySnapshot.findFirst({where:{organizationId,sourceId:s.sourceId,firstCapturedAt:{lt:s.firstCapturedAt}},
        orderBy:[{firstCapturedAt:'desc'},{id:'desc'}],select:{bodyText:true,contentHash:true,url:true,firstCapturedAt:true}}),
      tx.regulatorySnapshot.findFirst({where:{organizationId,sourceId:s.sourceId},orderBy:[{firstCapturedAt:'desc'},{id:'desc'}],select:{id:true}}),
      tx.businessProfile.findUnique({where:{organizationId},select:{version:true}}),
      tx.managedControl.findMany({where:{organizationId,enabled:true,theme:{in:themes},programmeImport:{status:'ACCEPTED'}},
        select:{id:true,title:true,version:true,theme:true,testProcedure:true,nextReviewAt:true,ownerId:true},
        orderBy:[{nextReviewAt:'asc'},{id:'asc'}],take:9}),
      tx.obligation.findUnique({where:{organizationId_originKey:{organizationId,originKey:key}},
        select:{id:true,title:true,status:true,controlLinks:{where:{organizationId},select:{control:{select:{title:true}}},take:8}}})
    ]);
    const stale=latest?.id!==s.id||profile?.version!==run.profileVersion;
    const usablePrevious=previous&&previous.url===s.url&&intact(previous.bodyText,previous.contentHash)?previous:null;
    const comparison=comparePassage(candidate.quote,usablePrevious?.bodyText);
    const prior=comparison.prior;
    const currentLanguage=classifyPassage(candidate.quote);
    const priorLanguage=prior?classifyPassage(prior.quote):null;
    const flags=languageSignals(candidate.quote);
    const warnings:string[]=[];
    if(stale)warnings.push('The source or profile has changed. Generate a fresh analysis before deciding.');
    if(Date.now()-s.lastCheckedAt.getTime()>7*86400000)warnings.push('The source check is over seven days old. Recheck it before creating work.');
    if(s.reviewStatus!=='REVIEWED')warnings.push('An independent reviewer still needs to review this source.');
    if(previous&&!usablePrevious)warnings.push('The earlier capture failed verification. Comparison is unavailable.');
    if(prior&&priorLanguage!==currentLanguage)warnings.push('The wording may change the type of instruction. Compare both excerpts in context.');
    if(flags.conditional||flags.exemption)warnings.push('Check whether a condition or exception affects the business.');
    if(candidate.interpretation&&currentLanguage&&currentLanguage!==candidate.language)warnings.push('The AI draft and the wording check disagree. Review the original passage.');
    if(candidate.dateMentions.length)warnings.push('Verify the meaning of each date before setting an internal target.');
    const words=matchControls(candidate.quote);
    const matches=[];
    for(const control of controls.slice(0,8)){
      const tasks=await tx.obligation.findMany({where:{organizationId,OR:[{controlId:control.id},{controlLinks:{some:{organizationId,controlId:control.id}}}]},
        orderBy:[{updatedAt:'desc'},{id:'asc'}],take:4,
        select:{id:true,title:true,status:true,dueDate:true,evidence:{where:{organizationId},orderBy:[{createdAt:'desc'},{id:'asc'}],take:21,
          select:{reviewStatus:true,scanStatus:true,reviewedAt:true,reviewerId:true,uploadedById:true}}}});
      matches.push({...control,nextReviewAt:control.nextReviewAt.toISOString().slice(0,10),
        terms:words.find(m=>m.id===control.theme)?.matchedTerms??[],
        moreTasks:tasks.length>3,tasks:tasks.slice(0,3).map(({evidence,dueDate,...task})=>({
          ...task,dueDate:dueDate.toISOString().slice(0,10),moreFiles:evidence.length>20,
          evidence:evidenceReadiness(evidence.slice(0,20))
        }))});
    }
    const cross=await crossPublication(tx,organizationId,s.sourceId,candidate,stale?null:run.profileVersion);
    if(cross.interpretations.some(i=>i.different)||cross.matches.some(m=>m.passages.some(p=>p.reasons.length)))warnings.push('Other publications contain qualifications or differences. Check scope and timing before accepting this suggestion.');
    const impact={cross,runId,key,stale,existing,matches,moreControls:controls.length>8,warnings,
      before:s.bodyText.slice(Math.max(0,candidate.start-240),candidate.start),
      after:s.bodyText.slice(candidate.end,candidate.end+240),
      quote:candidate.quote,sourceUrl:s.url,sourceTitle:s.title,sourceHash:s.contentHash,
      currentLanguage,priorLanguage,comparison,previousInvalid:!!previous&&!usablePrevious,
      previousHash:usablePrevious?.contentHash??null,previousAt:usablePrevious?.firstCapturedAt.toISOString()??null};
    return {impact,run,candidate};
}
export type ReviewImpact=Awaited<ReturnType<typeof reviewImpact>>;
