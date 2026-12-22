import type {Prisma} from '@prisma/client';
import type {AuthorizedContext} from './authorization';

// Both callers have already verified admin membership, scope and task identity
// in the same transaction. The mapping and its audit record commit together.
export async function writeControlLink(tx:Prisma.TransactionClient,ctx:AuthorizedContext,controlId:string,taskId:string,rationale:string){
  const {organizationId,userId:mappedById}=ctx;
  const link=await tx.controlLink.upsert({
    where:{controlId_obligationId:{controlId,obligationId:taskId}},
    create:{organizationId,controlId,obligationId:taskId,mappedById,rationale},
    update:{mappedById,rationale}
  });
  await tx.auditEvent.create({data:{organizationId,actorId:mappedById,action:'control.scope_mapped',
    entityType:'ControlLink',entityId:link.id,details:{controlId,taskId}}});
  return {id:link.id};
}
