// Local disposable test only. Real Next routes and database, synthetic providers and identities.
// Build with NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:55321 and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=local-test-only.
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {createServer as tcp} from 'node:net';
import {setTimeout as delay} from 'node:timers/promises';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {readFile,mkdir} from 'node:fs/promises';
import {chromium} from 'playwright';
const {assuranceFixture}=await import('../tests/helpers/assurance-fixture.ts');
import {fixturePdf} from '../tests/helpers/pdf-fixture.mjs';
const {monitorFixture,monitoringEnv}=await import('../tests/helpers/desk-monitor.ts');
const {db}=await import('../lib/server/db.ts');

const database=new URL(process.env.DATABASE_URL);
assert.ok(['localhost','127.0.0.1'].includes(database.hostname)&&['/postgres','/regpilot'].includes(database.pathname));
assert.equal(process.env.REGPILOT_DISPOSABLE_TEST,'true');
const local='http://127.0.0.1:55321',origin='http://localhost:55322';
assert.equal(process.env.NEXT_PUBLIC_SUPABASE_URL,local);
const users=new Map(),objects=new Map(),errors=[];
let app,browser,f,active;
const listen=(server,port)=>new Promise((resolve,reject)=>server.once('error',reject).listen(port,'127.0.0.1',resolve));
const services=createServer(async(req,res)=>{
 const path=new URL(req.url,local).pathname;
 res.setHeader('Content-Type','application/json');
 if(path==='/auth/v1/user'&&users.has(req.headers.authorization))return res.end(JSON.stringify(users.get(req.headers.authorization)));
 if(path==='/storage/v1/bucket/fixture')return res.end(JSON.stringify({id:'fixture',name:'fixture',public:false}));
 if(path.startsWith('/storage/v1/object/')){
  const key=path.replace('/storage/v1/object/','').replace(/^authenticated\//,'');
  if(req.method==='POST'){
   const buffers=[];for await(const chunk of req)buffers.push(chunk);
   objects.set(key,Buffer.concat(buffers));return res.end(JSON.stringify({Key:key}));
  }
  if(req.method==='GET'&&objects.has(key)){res.setHeader('Content-Type','application/pdf');return res.end(objects.get(key));}
 }
 res.writeHead(404);res.end('{}');
});
const scanner=tcp(socket=>{
 let data=Buffer.alloc(0);
 socket.on('data',chunk=>{
  data=Buffer.concat([data,chunk]);
  if(data.length>14&&data.subarray(-4).equals(Buffer.alloc(4)))socket.end('stream: OK\0');
 });
});
const button=(page,name)=>page.getByRole('button',{name,exact:true});
async function account(user,width){
 const context=await browser.newContext({viewport:{width,height:860},locale:'en-GB'});
 const id=user.externalId,exp=Math.floor(Date.now()/1000)+3600;
 const token='fixture.'+Buffer.from(JSON.stringify({sub:id,exp})).toString('base64url')+'.fixture';
 const identity={id,email:user.email,email_confirmed_at:new Date().toISOString(),aud:'authenticated',role:'authenticated',app_metadata:{},user_metadata:{}};
 users.set('Bearer '+token,identity);
 await context.addInitScript(auth=>localStorage.setItem('sb-127-auth-token',JSON.stringify(auth)),{
  access_token:token,refresh_token:'fictional-only',expires_at:exp,expires_in:3600,token_type:'bearer',user:identity
 });
 let deny=true;
 await context.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.origin===origin)return route.continue();
  const headers={'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'GET, POST, OPTIONS'};
  if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
  if(url.hostname==='login.microsoftonline.com'&&url.pathname.endsWith('/authorize')){
   assert.equal(url.searchParams.get('scope'),'https://graph.microsoft.com/Mail.ReadBasic');
   const callback=new URL(url.searchParams.get('redirect_uri'));
   assert.equal(callback.origin,origin);
   callback.hash=new URLSearchParams({state:url.searchParams.get('state'),...deny?{error:'access_denied'}:{code:'fixture-code'}});
   deny=false;
   return route.fulfill({contentType:'text/html',body:'<script>location.replace('+JSON.stringify(callback.href)+')</script>'});
  }
  if(url.hostname==='login.microsoftonline.com'&&url.pathname.endsWith('/token'))return route.fulfill({headers,json:{access_token:'fixture-graph-only'}});
  if(url.hostname==='graph.microsoft.com'){
   assert.equal(req.headers().prefer,'IdType="ImmutableId"');
   assert.equal(url.searchParams.get('$filter'),"flag/flagStatus eq 'flagged'");
   const value=[
    {id:'private-1-'+width,subject:'Review supplier returns',flag:{flagStatus:'flagged',dueDateTime:{dateTime:'2027-01-10T00:00:00'}}},
    {id:'private-2-'+width,subject:'Check renewal',flag:{flagStatus:'flagged'}},
    {id:'private-3-'+width,subject:'Do not import',flag:{flagStatus:'complete'}}
   ].map(i=>({...i,receivedDateTime:'2026-12-28T08:30:00Z',body:'private-body',webLink:'https://outlook.office.com/fixture'}));
   return route.fulfill({headers,json:{value}});
  }
  return route.abort();
 });
 const page=await context.newPage();
 active=page;page.setDefaultTimeout(10000);
 page.on('pageerror',error=>errors.push(error.message));
 page.on('response',async r=>{if(r.status()>=400&&r.url().includes('/api/'))console.log(r.status(),new URL(r.url()).pathname,(await r.text().catch(()=>'' )).slice(0,150));});
 await page.goto(origin+'/team/desk?organizationId='+(user===f.foreign?f.b.id:f.a.id));
 await page.getByRole('heading',{name:'My day',exact:true}).waitFor();
 return page;
}
async function layout(page,name){
 const overflow=await page.evaluate(()=>[document.documentElement,...document.querySelectorAll('section[aria-label="Outlook tasks"],section[aria-label="Latest control check"],section[aria-label="Follow-up recovery"],article,main')].some(el=>el.clientWidth&&el.scrollWidth>el.clientWidth+2));
 assert.equal(overflow,false,'overflow '+name);
 if(!await page.evaluate(()=>!!window.axe))await page.addScriptTag({path:'node_modules/axe-core/axe.min.js'});
 const findings=await page.evaluate(async()=>{
  const result=await window.axe.run(document.querySelector('section[aria-label="Outlook tasks"],section[aria-label="Latest control check"],section[aria-label="Follow-up recovery"]'),
   {runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa']}});
  return result.violations.map(v=>[v.id,v.nodes.map(n=>n.target)]);
 });
 assert.deepEqual(findings,[],'Automated accessibility scan '+name+' '+JSON.stringify(findings));
 await page.screenshot({path:'artifacts/'+name+'.png'});
}
async function journey(width){
 const staff=await account(f.editor,width);
 const title='Review returns '+width;
 // Lose the first reply after the server commits. The same request must be safe to repeat.
 const writes=[];
 let lost=width===390;
 if(lost)await staff.route(origin+'/api/workspace/work',async route=>{
  if(lost&&route.request().method()==='POST'&&route.request().postDataJSON().operation==='outlook'){
   lost=false;
   const committed=await route.fetch();
   assert.equal(committed.status(),200);
   await committed.dispose();
   return route.abort();
  }
  return route.continue();
 });
 staff.on('request',r=>{
  if(r.url()===origin+'/api/workspace/work'&&r.method()==='POST'&&r.postDataJSON().operation==='outlook')writes.push(r.postData());
 });
 await button(staff,'From Outlook').click();
 const flags=button(staff,'Flagged emails → tasks');
 await flags.click();
 await staff.getByText('Microsoft access was declined.').waitFor();
 await flags.click();
 await button(staff,'Select all 2').click();
 await staff.getByLabel('Task title',{exact:true}).first().fill(title);
 await button(staff,'Tomorrow').click();
 assert.equal(await staff.getByLabel(/^Due date/).first().inputValue(),'2027-01-10');
 await layout(staff,'flags-'+width);
 await button(staff,'Review selected (2)').click();
 await layout(staff,'review-'+width);
 await staff.getByText('10 Jan 2027',{exact:true}).waitFor();
 await button(staff,'Edit selection').click();
 assert.equal(await staff.getByLabel('Task title',{exact:true}).first().inputValue(),title);
 await button(staff,'Review selected (2)').click();
 assert.equal(writes.length,0);
 await button(staff,'Save 2 tasks').click();
 if(width===390){
  await staff.getByText(/You can retry the same selection/).waitFor();
  await button(staff,'Save 2 tasks').click();
  await staff.getByText(/0 created · 2 already saved/).waitFor();
 }else await staff.getByText(/2 created · 0 already saved/).waitFor();
 assert.equal(writes.length,width===390?2:1);
 assert.doesNotMatch(writes[0],/private-|webLink|outlook.office|Review supplier returns|fixture-graph-only|Do not import/);
 await button(staff,'Open task '+title).click();
 await button(staff,'Start task').click();
 await staff.getByText('Task started.').waitFor();
 const bytes=fixturePdf([['Fictional review of returned items and supporting records.']]);
 await staff.getByLabel('Choose PDF or Word evidence').setInputFiles({name:'returns.pdf',mimeType:'application/pdf',buffer:bytes});
 await button(staff,'Attach evidence').click();
 await staff.getByText(/File received/).waitFor();
 await staff.getByText(/Inspect document · returns.pdf/).waitFor();
 assert.equal(await button(staff,'Save independent review').count(),0);
 await staff.getByText(/checks for updates/).waitFor();
 if(width===320)await staff.getByLabel('Choose PDF or Word evidence').setInputFiles({name:'pending.pdf',mimeType:'application/pdf',buffer:bytes});
 const reviewer=await account(f.admin,width);
 await button(reviewer,'See waiting reviews →').click();
 await reviewer.getByText(title,{exact:true}).first().click();
 await button(reviewer,'Inspect file ↓').click();
 const [download]=await Promise.all([reviewer.waitForEvent('download'),button(reviewer,'Download verified original').click()]);
 assert.deepEqual(await readFile(await download.path()),bytes);
 await reviewer.locator('select[name=decision]').selectOption('APPROVED');
 await reviewer.getByLabel('Why did you choose this?').fill('The original matches our fictional return record for this test.');
 await reviewer.getByLabel(/I reviewed this original/).check();
 await button(reviewer,'Save independent review').click();
 await reviewer.getByText(/File review saved/).waitFor();
 active=staff;
 await staff.bringToFront();
 await staff.evaluate(()=>window.dispatchEvent(new Event('focus')));
 if(width===320){
  await button(staff,'Load updated task').waitFor();
  assert.equal(await staff.getByLabel('Choose PDF or Word evidence').evaluate(el=>el.files[0].name),'pending.pdf');
  await button(staff,'Load updated task').click();
 }
 await staff.getByLabel('What was completed?').fill('Verified this fictional return against the independently reviewed attachment.');
 await staff.getByLabel(/I have checked the selected/).check();
 await button(staff,'Complete with verified evidence').click();
 await staff.getByText('Completion record saved',{exact:true}).waitFor();
 await button(staff,'See what’s next →').click();
 await button(staff,'From Outlook').click();
 await flags.click();
 await button(staff,'Select all 2').click();
 await button(staff,'Tomorrow').click();
 await button(staff,'Review selected (2)').click();
 await button(staff,'Save 2 tasks').click();
 await staff.getByText(/0 created · 2 already saved/).waitFor();
 const task=await db.obligation.findFirstOrThrow({where:{organizationId:f.a.id,title},include:{evidence:true}});
 assert.equal(task.status,'COMPLETE');assert.equal(task.assigneeId,f.ed.userId);
 assert.equal(task.evidence[0].reviewerId,f.ad.userId);
 assert.equal(task.evidence[0].uploadedById,f.ed.userId);
 assert.equal(writes.length,width===390?3:2);assert.deepEqual(errors,[]);
 console.log('Passed from sign-in denial to reviewed completion and replay at width',width);
 await reviewer.context().close();await staff.context().close();
}
async function controlJourney(){
 Object.assign(process.env,monitoringEnv,{SUPABASE_URL:local});
 const m=await monitorFixture(f);
 const open=async(user,width)=>{
  const page=await account(user,width);
  await page.getByRole('button',{name:/Control follow-ups/}).click();
  await page.locator('section[aria-label="Work list"]').getByText(m.task.title,{exact:true}).first().click();
  const panel=page.getByRole('region',{name:'Latest control check'});
  await panel.getByText('One check failed',{exact:true}).waitFor();
  await panel.getByText(/Remove the unexpected access/).waitFor();
  return {page,panel};
 };
 const {page:staff,panel}=await open(f.editor,320);
 assert.equal(await panel.getByRole('button',{name:/Check again/}).count(),0);
 await panel.getByText('Ask an administrator in Teams').click();
 const send=button(panel,'Open Teams draft');
 assert.equal(await send.isDisabled(),true);
 const menu=panel.getByRole('combobox',{name:'Administrator'});
 assert.deepEqual((await menu.locator('option').allTextContents()).slice(1).sort(),[f.admin.email,f.owner.email].sort());
 await menu.selectOption(f.admin.email);
 // Intercept the draft before any external navigation. Check the exact recipient and content.
 await staff.evaluate(()=>{window.open=(url)=>{window.capturedDraft=url;return null;};});
 await send.click();
 const draft=new URL(await staff.evaluate(()=>window.capturedDraft));
 const link=origin+'/team/desk?'+new URLSearchParams({organizationId:f.a.id,taskId:m.task.id});
 assert.equal(draft.origin,'https://teams.microsoft.com');
 assert.equal(draft.searchParams.get('users'),f.admin.email);
 assert.equal(draft.searchParams.get('message'),'Please review the connection and request a fresh check in RegPilot. Workspace access is required. '+link);
 await layout(staff,'source-owner-320');
 await panel.getByText('Ask an administrator in Teams').click();
 const pdf=fixturePdf([['Access list for a fictional permission change.']]);
 await staff.getByLabel('Choose PDF or Word evidence').setInputFiles({name:'permissions.pdf',mimeType:'application/pdf',buffer:pdf});
 await button(staff,'Attach evidence').click();
 await staff.getByText(/File received/).waitFor();
 const {page:cooling,panel:limited}=await open(f.admin,390);
 assert.equal(await limited.getByRole('button',{name:/Check again after/}).isDisabled(),true);
 await layout(cooling,'source-cooldown-390');
 await cooling.context().close();
 await db.evidenceConnector.update({where:{id:m.connectorId},data:{lastSuccessAt:new Date(Date.now()-360000)}});
 const admin=await account(f.admin,1360);
 await admin.goto(link);
 const adminPanel=admin.getByRole('region',{name:'Latest control check'});
 await button(adminPanel,'Check again').waitFor();
 assert.equal(await adminPanel.getByText('Ask an administrator in Teams').count(),0);
 await layout(admin,'source-admin-1360');
 await button(admin,'Inspect file ↓').click();
 const [download]=await Promise.all([admin.waitForEvent('download'),button(admin,'Download verified original').click()]);
 assert.deepEqual(await readFile(await download.path()),pdf);
 await admin.locator('select[name=decision]').selectOption('APPROVED');
 await admin.getByLabel('Why did you choose this?').fill('The original matches our fictional access record for this test.');
 await admin.getByLabel(/I reviewed this original/).check();
 await button(admin,'Save independent review').click();
 await admin.getByText(/File review saved/).waitFor();
 await adminPanel.getByText('One check failed',{exact:true}).waitFor();
 assert.equal(await button(admin,'Complete with verified evidence').count(),0);
 const [response]=await Promise.all([
  admin.waitForResponse(r=>r.url()===origin+'/api/workspace/connectors/'+m.connectorId&&r.request().method()==='PATCH'),
  button(adminPanel,'Check again').click()
 ]);
 assert.equal(response.status(),200);
 await adminPanel.getByText('Check requested',{exact:true}).waitFor();
 assert.equal(await button(adminPanel,'Check again').count(),0);
 assert.equal(await db.auditEvent.count({where:{entityId:m.connectorId,action:'connector.manual_due'}}),1);
 const run=await m.collect('PASS');
 // Move the freshness deadline into the warning window without waiting a day.
 await db.evidenceConnector.update({where:{id:m.connectorId},data:{lastSuccessAt:new Date(Date.now()-23.5*3600000)}});
 active=staff;
 await staff.bringToFront();
 await staff.evaluate(()=>window.dispatchEvent(new Event('focus')));
 await panel.getByText('Latest checks passed').waitFor();
 await panel.getByText('Less than an hour left.').waitFor();
 await layout(staff,'source-recovered-320');
 assert.equal((await db.obligation.findUniqueOrThrow({where:{id:m.task.id}})).status,'OPEN');
 await staff.getByLabel('What was completed?').fill('Rechecked access and verified the reviewed permission list.');
 await staff.getByLabel(/I have checked the selected/).check();
 await button(staff,'Complete with verified evidence').click();
 await staff.getByText('Completion record saved',{exact:true}).waitFor();
 await staff.getByText('Inspect completion record',{exact:true}).click();
 await staff.getByText(run.resultHash,{exact:true}).waitFor();
 assert.deepEqual(errors,[]);
 console.log('Passed mobile assignment, Teams draft and deep link, independent review, failed check, retest, expiry warning, recovery and receipt');
 await admin.context().close();await staff.context().close();
 await retryJourney(m);
}
async function retryJourney(m){
 const {claimAutomationEvent,executeAutomationEvent,runAutomationBatch}=await import('../lib/server/automation-queue.ts');
 const run=await m.collect('FAIL',{},true);
 const event=await db.automationEvent.findFirstOrThrow({where:{connectorId:m.connectorId,runId:run.id}});
 for(let attempt=1;attempt<=5;attempt++){
  await db.automationEvent.update({where:{id:event.id},data:{availableAt:new Date(0)}});
  const job=await claimAutomationEvent({id:event.id,organizationId:f.a.id});
  assert.ok(job);
  const outcome=await executeAutomationEvent(job,async()=>{throw Error('Fictional private provider detail');});
  assert.equal(outcome,attempt===5?'DEAD':'RETRY_SCHEDULED');
 }
 const area=page=>page.getByRole('region',{name:'Follow-up recovery'});
 const staff=await account(f.editor,390);
 await staff.getByRole('region',{name:'Team overview'}).waitFor();
 assert.equal(await area(staff).count(),0);
 await staff.context().close();
 const page=await account(f.admin,320);
 const panel=area(page);
 await button(panel,'Review follow-ups').click();
 await panel.getByText('Review access permissions',{exact:true}).waitFor();
 await button(panel,'Retry follow-up').click();
 await button(panel,'Cancel').click();
 assert.equal((await db.automationEvent.findUniqueOrThrow({where:{id:event.id}})).replayCount,0);
 await button(panel,'Retry follow-up').click();
 await layout(page,'recovery-confirm-320');
 const response=page.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/api/workspace/automations'));
 await button(panel,'Confirm retry').click();
 assert.equal((await response).status(),200);
 await panel.getByText('Queued',{exact:true}).waitFor();
 await page.reload();
 await button(panel,'Review follow-ups').click();
 await panel.getByText('Queued',{exact:true}).waitFor();
 const result=await runAutomationBatch(5,2);
 assert.deepEqual(result.outcomes,['DONE']);
 await button(panel,'Refresh status').click();
 await panel.getByText('Processed',{exact:true}).waitFor();
 await layout(page,'recovery-done-320');
 assert.doesNotMatch(await panel.innerText(),/private provider detail|leaseToken|encryptedSecret/);
 assert.equal(await db.auditEvent.count({where:{entityId:event.id,action:'automation.replay_requested'}}),1);
 assert.equal(await db.obligation.count({where:{connectorId:m.connectorId,status:'OPEN'}}),1);
 await button(panel,'Open control tasks →').click();
 await page.getByText(m.task.title,{exact:true}).first().click();
 await page.getByRole('region',{name:'Latest control check'}).getByText('One check failed',{exact:true}).waitFor();
 assert.deepEqual(errors,[]);
 await page.context().close();
 console.log('Passed administrator recovery, cancellation, persistent status, one task and fresh human review on mobile');
}
try{
 await mkdir('artifacts',{recursive:true});
 await listen(services,55321);await listen(scanner,55323);
 f=await assuranceFixture();
 await db.organization.update({where:{id:f.a.id},data:{name:'Northfield Supplies'}});
 await db.user.update({where:{id:f.ed.userId},data:{email:'alex.'+f.a.id.slice(0,5)+'@example.invalid'}});
 f.editor.email='alex.'+f.a.id.slice(0,5)+'@example.invalid';
 process.env.REGPILOT_AI_ALLOWED_EMAILS+=','+f.editor.email;
 const env={...monitoringEnv,SUPABASE_URL:local,PATH:process.env.PATH,HOME:process.env.HOME,DATABASE_URL:database.href,NODE_ENV:'production',NEXT_TELEMETRY_DISABLED:'1',
  NEXT_PUBLIC_SUPABASE_URL:local,NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:'local-test-only',SUPABASE_SECRET_KEY:'fixture',
  REGPILOT_WORKSPACE_ENABLED:'true',REGPILOT_EVIDENCE_ENABLED:'true',REGPILOT_EVIDENCE_BUCKET:'fixture',
  REGPILOT_CLAMD_HOST:'127.0.0.1',REGPILOT_CLAMD_PORT:'55323',REGPILOT_AI_ALLOWED_EMAILS:process.env.REGPILOT_AI_ALLOWED_EMAILS,
  REGPILOT_DESK_MICROSOFT:JSON.stringify({[f.a.id]:{client:randomUUID(),tenant:randomUUID()}})};
 app=spawn(process.execPath,['node_modules/next/dist/bin/next','start','-H','127.0.0.1','-p','55322'],{env,stdio:'inherit'});
 for(let i=0;i<60;i++){
  if(app.exitCode!==null)throw Error('Local test host stopped');
  if(await fetch(origin+'/team/desk').then(r=>r.ok).catch(()=>false))break;
  await delay(250);
 }
 browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined});
 for(const width of [1360,1024,768,390,320])await journey(width);
 const viewer=await account(f.staff,390);
 assert.equal(await button(viewer,'From Outlook').count(),0);
 await button(viewer,'☰ Menu').click();
 await button(viewer,'Microsoft 365').click();
 await button(viewer,'Outlook inbox').waitFor();
 assert.equal(await button(viewer,'Flagged emails → tasks').count(),0);
 const editor=await account(f.foreign,390);
 await button(editor,'From Outlook').click();
 await button(editor,'Enter a task by hand').click();
 await editor.getByLabel('What needs doing?').waitFor();
 console.log('Passed viewer and unconfigured workspace checks');
 await controlJourney();
} catch(e){
 if(active&&!active.isClosed()){
  await active.screenshot({path:'artifacts/outlook-error.png'});
  console.error((await active.locator('body').innerText()).slice(0,1200),errors);
 }
 throw e;
} finally{
 await browser?.close();app?.kill('SIGTERM');scanner.close();services.close();if(f)await f.cleanup();
}
