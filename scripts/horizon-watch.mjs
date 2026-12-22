// Run this on an independent always-on host. Credentials stay in the process environment.
import {setTimeout as delay} from 'node:timers/promises';
const origin=new URL(process.env.REGPILOT_PUBLIC_ORIGIN||'');
const key=process.env.REGPILOT_HORIZON_REFRESH_SECRET;
if(origin.protocol!=='https:'||origin.href!==origin.origin+'/'||!key||key.length<32||key.length>256)throw Error('Check origin and dedicated secret');
const once=process.argv.includes('--once');
do{
 let ok=false;
 try{
  const r=await fetch(new URL('/api/internal/horizon-refresh',origin),{method:'POST',redirect:'error',headers:{Authorization:'Bearer '+key},signal:AbortSignal.timeout(125000)});
  const status=await r.json();
  ok=r.ok&&status.health==='current'&&status.texts==='current';
  console.log(JSON.stringify({at:new Date(),ok,status:r.status,state:status.state,health:status.health,texts:status.texts,textCheckedAt:status.textCheckedAt,generatedAt:status.generatedAt,failures:status.failures}));
 }catch{console.error(JSON.stringify({at:new Date(),ok:false,error:'Refresh endpoint unavailable'}));}
 if(once){process.exitCode=ok?0:1;break;}
 await delay(5*60000);
}while(true);
