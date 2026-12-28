'use client';
import {useEffect,useRef,useState} from 'react';
import css from './desk.module.css';

type Snapshot={
 monitor?:{state:string;capturedAt:string|null;expiresAt:string|null}|null;
 organizationId:string;workflow:{stage:string;actor:string};
 task:{id:string;updatedAt:string;evidence:{id:string;reviewVersion:number}[]}
};
type Props={current:Snapshot;busy:boolean;refresh:()=>void;
 request:(url:string,init:RequestInit)=>Promise<Snapshot>};
const revision=(r:Snapshot)=>JSON.stringify([
 r.monitor??null,r.task.updatedAt,r.workflow.stage,r.workflow.actor,r.task.evidence.map(file=>[file.id,file.reviewVersion])
]);

// Watch for a review decision or a new collection. Re-read through the
// authenticated task endpoint. A change is a reason to reload, never an approval.
export function ReviewWatch({current,busy,request,refresh}:Props){
 const root=useRef<HTMLDivElement>(null);
 const [status,set]=useState<'waiting'|'changed'|'offline'>('waiting');
 const changed=status==='changed';
 useEffect(()=>{
  if(busy||changed)return;
  const {organizationId,task:{id}}=current;
  const url='/api/workspace/work?'+new URLSearchParams({organizationId,taskId:id});
  const cancel=new AbortController();
  let running=false;
  async function check(){
   if(running||document.hidden||!root.current?.getClientRects().length)return;
   running=true;
   try{
    const result=await request(url,{signal:AbortSignal.any([cancel.signal,AbortSignal.timeout(12000)])});
    if(cancel.signal.aborted||document.hidden)return;
    if(result.organizationId!==organizationId||result.task.id!==id)throw Error();
    if(revision(result)===revision(current)){set('waiting');return;}
    const article=root.current?.closest('article');
    // Preserve any manual edits, selected files and open inspectors.
    if(!article||article.hasAttribute('data-edited')||article.querySelector('details[open],input:focus,textarea:focus,select:focus')){
     set('changed');return;
    }
    refresh();
   }catch{if(!cancel.signal.aborted)set('offline');}
   finally{running=false;}
  }
  const timer=setInterval(check,30000);
  window.addEventListener('focus',check);
  document.addEventListener('visibilitychange',check);
  return ()=>{
   cancel.abort();clearInterval(timer);
   window.removeEventListener('focus',check);
   document.removeEventListener('visibilitychange',check);
  };
 },[current,busy,changed,request,refresh]);
 return <div ref={root} role="status" className={css.reviewWatch}>
  {changed?<><p>This task changed. Loading the update will clear any unsaved edits.</p>
   <button type="button" disabled={busy} className={css.secondary} onClick={refresh}>Load updated task</button></>:
   status==='offline'?'Couldn’t check for changes. Retrying while this task is open.':
   'This task checks for updates every 30 seconds while visible.'}
 </div>;
}
