import type {Prisma} from '@prisma/client';
import type {AuthorizedContext} from './authorization';
import {db} from './db';
import {readMember,MEMBERS} from './workspace-member';
import {IntelligenceError} from './workspace-error';

type Identity=Awaited<ReturnType<typeof readMember>>;
/**
 * Read one committed tenant snapshot without entering the organisation's writer queue.
 * PostgreSQL itself rejects writes and row locks. Keep external I/O outside this callback.
 * A fresh primary read checks for revocation or a role change before results leave the service.
 */
export async function workspaceSnapshot<T>(ctx:AuthorizedContext,
 read:(tx:Prisma.TransactionClient,actor:Identity)=>Promise<T>,roles:readonly string[]=MEMBERS){
 const {actor,value}=await db.$transaction(async tx=>{
  await tx.$executeRaw`SET TRANSACTION READ ONLY`;
  const actor=await readMember(tx,ctx,roles);
  return {actor,value:await read(tx,actor)};
 },{isolationLevel:'RepeatableRead',maxWait:5000,timeout:12000});
 const current=await readMember(db,ctx,roles);
 if(current.role!==actor.role||current.email!==actor.email)
   throw new IntelligenceError('Workspace permission changed. Refresh before continuing.',403);
 return value;
}
