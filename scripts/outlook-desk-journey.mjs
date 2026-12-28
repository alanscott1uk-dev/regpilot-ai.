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
 const overflow=await page.evaluate(()=>[document.documentElement,...document.querySelectorAll('section[aria-label="Outlook tasks"],article,main')].some(el=>el.clientWidth&&el.scrollWidth>el.clientWidth+2));
 assert.equal(overflow,false,'overflow '+name);
 if(!await page.evaluate(()=>!!window.axe))await page.addScriptTag({path:'node_modules/axe-core/axe.min.js'});
 const findings=await page.evaluate(async()=>{
  const result=await window.axe.run(document.querySelector('section[aria-label="Outlook tasks"]'),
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
try{
 await mkdir('artifacts',{recursive:true});
 await listen(services,55321);await listen(scanner,55323);
 f=await assuranceFixture();
 await db.organization.update({where:{id:f.a.id},data:{name:'Northfield Supplies'}});
 await db.user.update({where:{id:f.ed.userId},data:{email:'alex.'+f.a.id.slice(0,5)+'@example.invalid'}});
 f.editor.email='alex.'+f.a.id.slice(0,5)+'@example.invalid';
 process.env.REGPILOT_AI_ALLOWED_EMAILS+=','+f.editor.email;
 const env={PATH:process.env.PATH,HOME:process.env.HOME,DATABASE_URL:database.href,NODE_ENV:'production',NEXT_TELEMETRY_DISABLED:'1',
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
} catch(e){
 if(active&&!active.isClosed()){
  await active.screenshot({path:'artifacts/outlook-error.png'});
  console.error((await active.locator('body').innerText()).slice(0,1200),errors);
 }
 throw e;
} finally{
 await browser?.close();app?.kill('SIGTERM');scanner.close();services.close();if(f)await f.cleanup();
}
