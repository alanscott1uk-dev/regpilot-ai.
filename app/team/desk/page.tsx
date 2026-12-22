'use client';
import EmailSignIn from '../../components/email-sign-in';
import {useWorkspaceContext} from '../../../lib/client/workspace-context';
import Desk from './desk';
import css from './desk.module.css';

export default function WorkDesk(){
 const ctx=useWorkspaceContext();
 if(ctx.loading||!ctx.organizationId)return <main className={css.gate}>
   <span>RegPilot</span><h1>Work desk</h1>
   {ctx.error&&<p role="alert">{ctx.error}</p>}
   {ctx.loading?<p>Opening your workspace…</p>:!ctx.signedIn?<EmailSignIn destination="/team/desk"/>:
     ctx.organisations.length?<label>Choose an organisation <select value="" onChange={e=>ctx.chooseOrganization(e.target.value)}>
       <option value="" disabled>Choose a workspace</option>{ctx.organisations.map(org=><option key={org.id} value={org.id}>{org.name}</option>)}
     </select></label>:<a href="/team/setup">Set up a workspace</a>}
 </main>;
 return <Desk startWithDay key={ctx.revision} org={ctx.organizationId} user={ctx.userId} orgs={ctx.organisations} switchOrg={ctx.chooseOrganization} request={ctx.request} requestResponse={ctx.requestResponse} capture={ctx.capture}/>;
}
