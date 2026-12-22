import {workspaceSnapshot} from './workspace-snapshot';
import {capacitySummary} from '../horizon/capacity';
import type {AuthorizedContext} from './authorization';
import {IntelligenceError} from './workspace-error';

export function reviewScope(organizationId:string){
  return {organizationId,OR:[{automationKey:{startsWith:'horizon:'}},
    {intelligenceDecisions:{some:{organizationId,decision:'ACCEPTED' as const}}}]};
}
export function reviewCapacity(ctx:AuthorizedContext){
  return workspaceSnapshot(ctx,async tx=>{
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
