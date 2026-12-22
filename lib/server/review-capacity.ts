import {capacitySummary} from '../horizon/capacity';
import type {AuthorizedContext} from './authorization';
import {IntelligenceError,transaction} from './intelligence-service';
import {requireMember} from './workspace-member';

export function reviewScope(organizationId:string){
  return {organizationId,OR:[{automationKey:{startsWith:'horizon:'}},
    {intelligenceDecisions:{some:{organizationId,decision:'ACCEPTED' as const}}}]};
}
export function reviewCapacity(ctx:AuthorizedContext){
  return transaction(ctx,async tx=>{
    await requireMember(tx,ctx);
    const organizationId=ctx.organizationId;
    // Include prior completed work to distinguish a new tenant from quiet weeks.
    // Never compute a projection from a truncated or cross-workspace sample.
    const rows=await tx.obligation.findMany({
      where:reviewScope(organizationId),
      select:{createdAt:true,completedAt:true,dueDate:true,status:true},take:10001
    });
    if(rows.length>10000)throw new IntelligenceError('History exceeds 10,000 review tasks. No partial forecast was calculated.',409);
    return capacitySummary(rows,Date.now());
  });
}
