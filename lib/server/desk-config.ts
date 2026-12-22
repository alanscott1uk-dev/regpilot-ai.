import {z} from 'zod';
import {transaction} from './intelligence-service';
import {requireMember} from './workspace-member';
import type {AuthorizedContext} from './authorization';
const registration=z.object({client:z.uuid(),tenant:z.uuid(),drive:z.string().regex(/^[\w!.-]{5,200}$/).optional(),
 host:z.string().regex(/^[a-z0-9-]+\.sharepoint\.com$/).optional()}).strict();
export function officeRegistration(id:string){
 try{
  const raw=JSON.parse(process.env.REGPILOT_DESK_MICROSOFT||'{}');
  const parsed=registration.safeParse(raw[id]);
  return parsed.success?parsed.data:null;
 }catch{return null;}
}
export async function deskConfig(ctx:AuthorizedContext){
 return transaction(ctx,async tx=>{
  await requireMember(tx,ctx);
  return {organizationId:ctx.organizationId,office:officeRegistration(ctx.organizationId)};
 });
}
