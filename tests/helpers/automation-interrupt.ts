// Exit before committing the effect. This bypasses all application catch/finally handlers.
import assert from 'node:assert/strict';
import {claimAutomationEvent,executeAutomationEvent} from '../../lib/server/automation-queue';
import {applyConnectorReaction} from '../../lib/server/connector-reactions';
async function interrupt(){
 const [id,organizationId]=process.argv.slice(2);
 assert.ok(id&&organizationId&&process.env.REGPILOT_INTERRUPT_TEST===id);
 assert.ok(['127.0.0.1','localhost','[::1]'].includes(new URL(process.env.DATABASE_URL!).hostname)&&process.env.NODE_ENV!=='production');
 const event=await claimAutomationEvent({id,organizationId});
 assert.ok(event);
 await executeAutomationEvent(event,async (tx,current)=>{
  assert.equal(await applyConnectorReaction(tx,current),'DONE');
  assert.equal(await tx.obligation.count({where:{organizationId,connectorId:current.connectorId}}),1);
  assert.equal(await tx.auditEvent.count({where:{organizationId,action:'connector.task_observation'}}),1);
  process.exit(71);
 });
 throw Error('Expected to exit within the reaction');
}
interrupt().catch(()=>process.exit(72));
