import {z} from 'zod';
import type {Prisma} from '@prisma/client';
import {hashValue} from '../regulatory/intelligence';
import {marketSectors,type MarketSector} from '../horizon/market-sources';
import {routeMarketPublications,scoreMarketRouting} from '../horizon/market-routing';
import {marketSample} from './market-source-sample';
import {transaction,IntelligenceError} from './intelligence-service';
import {ADMIN,WRITER,requireMember} from './workspace-member';
import type {AuthorizedContext} from './authorization';

const market=z.enum(['UK','EU','US']);
const sector=z.custom<MarketSector>(v=>typeof v==='string'&&Object.hasOwn(marketSectors,v));
const digest=z.string().regex(/^[a-f0-9]{64}$/);
const label=z.object({id:z.string().min(1).max(3000),reference:z.enum(['RELEVANT','IRRELEVANT','UNCERTAIN'])}).strict();
const review=z.object({digest,labels:z.array(label).min(1).max(10),reason:z.string().trim().min(15).max(600)});
const command=z.discriminatedUnion('op',[
 z.object({op:z.literal('seal'),id:z.uuid(),market,sector,scope:z.string().trim().min(15).max(400),topics:z.string().trim().min(1).max(700)}).strict(),
 review.extend({op:z.literal('review'),id:z.uuid()}).strict()
]);
const basis=z.object({engine:z.literal('market-phrases-v1'),market,sector,scope:z.string(),topics:z.string(),source:z.url(),
 checkedAt:z.iso.datetime(),start:z.iso.date(),end:z.iso.date(),sourceDigest:digest,more:z.boolean(),total:z.number().int().nonnegative().nullable(),
 records:z.array(z.object({id:z.string(),title:z.string(),url:z.url(),date:z.iso.date(),detail:z.string()})).min(1).max(10),
 decisions:z.array(z.object({id:z.string(),phrase:z.string().nullable()})).min(1).max(10)});
const sealed=z.object({requestHash:digest,digest,basis});
const entityType='MarketRoutingSample',sealAction='market-routing.sealed',reviewAction='market-routing.reviewed';
function readSeal(raw:unknown){
 const data=sealed.parse(raw);
 if(hashValue(data.basis)!==data.digest)throw new IntelligenceError('The retained market sample failed its integrity check.',409);
 return data;
}
export async function changeMarketRouting(ctx:AuthorizedContext,raw:unknown,load=marketSample){
 const d=command.parse(raw),where={organizationId:ctx.organizationId,entityType,entityId:d.id};
 if(d.op==='seal'){
  const requestHash=hashValue(d);
  async function existing(tx:Prisma.TransactionClient){
   await requireMember(tx,ctx,WRITER);
   const prior=await tx.auditEvent.findFirst({where:{...where,action:sealAction}});
   if(prior&&(prior.actorId!==ctx.userId||readSeal(prior.details).requestHash!==requestHash))throw new IntelligenceError('This identifier already belongs to another sample.',409);
   return !!prior;
  }
  if(await transaction(ctx,existing))return {id:d.id};
  try{routeMarketPublications([],d.topics);}catch{throw new IntelligenceError('Enter one to eight comma-separated topics of up to 80 characters each.',400);}
  const result=await load(d.sector,d.market),s=result.sample;
  if(s.market!==d.market||s.sector!==d.sector)throw new IntelligenceError('The source returned a different market or sector.',409);
  if(!s.records.length)throw new IntelligenceError('The current sample contains no publications to review.',409);
  const frozen=basis.parse({engine:'market-phrases-v1',market:s.market,sector:s.sector,scope:d.scope,topics:d.topics,source:s.source,checkedAt:s.checkedAt,
   start:s.start,end:s.end,sourceDigest:result.sha256,more:s.more,total:s.total,records:s.records,decisions:routeMarketPublications(s.records,d.topics)});
  return transaction(ctx,async tx=>{
   if(await existing(tx))return {id:d.id};
   if(await tx.auditEvent.count({where:{organizationId:ctx.organizationId,entityType,action:sealAction}})>=100)throw new IntelligenceError('This workspace already has 100 routing samples.',429);
   await tx.auditEvent.create({data:{...where,id:d.id,action:sealAction,actorId:ctx.userId,details:{requestHash,basis:frozen,digest:hashValue(frozen)}}});return {id:d.id};
  });
 }
 return transaction(ctx,async tx=>{
  await requireMember(tx,ctx,ADMIN);
  const original=await tx.auditEvent.findFirst({where:{...where,action:sealAction}});
  if(!original)throw new IntelligenceError('Market sample unavailable.',404);
  if(original.actorId===ctx.userId)throw new IntelligenceError('A different administrator must review the sample.',403);
  const s=readSeal(original.details);
  if(d.digest!==s.digest)throw new IntelligenceError('The reviewed sample identity differs.',409);
  try{scoreMarketRouting(s.basis.decisions,d.labels);}catch{throw new IntelligenceError('Classify every retained publication exactly once.',400);}
  const value={digest:s.digest,labels:[...d.labels].sort((a,b)=>a.id.localeCompare(b.id)),reason:d.reason};
  const prior=await tx.auditEvent.findFirst({where:{...where,action:reviewAction}});
  if(prior){
   if(prior.actorId!==ctx.userId||hashValue(prior.details)!==hashValue(value))throw new IntelligenceError('An independent review is already recorded.',409);
  }else await tx.auditEvent.create({data:{...where,action:reviewAction,actorId:ctx.userId,details:value}});
  return {id:d.id};
 });
}
export async function marketRoutingWorkspace(ctx:AuthorizedContext){
 return transaction(ctx,async tx=>{
  const actor=await requireMember(tx,ctx);
  const events=await tx.auditEvent.findMany({where:{organizationId:ctx.organizationId,entityType,action:{in:[sealAction,reviewAction]}},orderBy:[{createdAt:'desc'},{id:'desc'}],take:200});
  const reviews=new Map(events.filter(e=>e.action===reviewAction).map(e=>[e.entityId,e]));
  return {organizationId:ctx.organizationId,canSeal:WRITER.includes(actor.role),samples:events.filter(e=>e.action===sealAction).map(e=>{
   const {basis:b,digest}=readSeal(e.details),r=reviews.get(e.entityId),checked=r?review.parse(r.details):null;
   if(checked&&(checked.digest!==digest||r!.actorId===e.actorId))throw new IntelligenceError('The review differs from the retained sample.',409);
   const reveal=!!checked||e.actorId===ctx.userId;
   return {id:e.entityId,digest,market:b.market,sector:b.sector,scope:b.scope,source:b.source,checkedAt:b.checkedAt,start:b.start,end:b.end,
    sourceDigest:b.sourceDigest,more:b.more,total:b.total,records:b.records,topics:reveal?b.topics:null,decisions:reveal?b.decisions:null,
    canReview:!r&&e.actorId!==ctx.userId&&ADMIN.includes(actor.role),review:checked,score:checked?scoreMarketRouting(b.decisions,checked.labels):null};
  })};
 });
}
