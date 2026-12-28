'use client';
import {dayItems,dueLabel,guideStep,type DayItem} from '../../../lib/desk-guide';
import css from './desk.module.css';

export type GuideProps={
 actorId:string;items:DayItem[]|null;error:string;today:string;writable:boolean;admin?:boolean;
 counts:Record<string,number|undefined>;retry:()=>void;openTask:(id:string)=>void;
 openFolder:(key:'mine'|'review'|'overdue'|'gaps'|'sources'|'open')=>void;newTask:()=>void;office:()=>void;
};

export function DayGuide({actorId,items,error,today,writable,admin,counts,retry,openTask,openFolder,newTask,office}:GuideProps){
 const [first,...more]=dayItems(items??[],actorId);
 const review=admin&&!!counts.review,hasOpen=!!counts.open;
 const waiting=first&&(!writable||!first.workflow.canAct||first.workflow.actor!=='you');
 return <>
  <header className={css.dayHead}>
   <div><small>{new Date(today+'T00:00:00Z').toLocaleDateString('en-GB',{dateStyle:'full',timeZone:'UTC'})}</small><h1>My day</h1></div>
   {writable&&<div className={css.quick}>
    <button type="button" className={css.secondary} onClick={office}>From Outlook</button>
    <button type="button" className={css.secondary} onClick={newTask}>＋ New task</button>
   </div>}
  </header>
  {error?<p className={css.error} role="alert">We couldn’t load your tasks. <button onClick={retry}>Try again</button></p>:
   !items?<p role="status">Finding your next task…</p>:
   <div className={css.dayLayout}>
    <section className={css.personal} aria-label="Your tasks">
     {first?<>
      <div className={css.nextTask}>
       <div className={css.taskWhen}><span>{waiting?writable?'Waiting for help':'View only':'Up next'}</span>
        <time dateTime={first.dueDate.slice(0,10)} data-late={first.dueDate.slice(0,10)<today}>{dueLabel(first.dueDate,today)}</time>
       </div>
       <h2>{first.title}</h2>
       <p>{first.category==='Automated evidence follow-up'?'Check the latest reading and see what needs fixing.':guideStep(first.workflow,writable).hint}</p>
       <button type="button" className={css.primary} onClick={()=>openTask(first.id)}>{waiting?'Check task status':first.status==='IN_PROGRESS'?'Continue my task':'Open my task'} <span aria-hidden="true">→</span></button>
      </div>
      <div className={css.upcoming}>
       <div><b>Assigned to you · {counts.mine}</b><button aria-label="View all my tasks" onClick={()=>openFolder('mine')}>View all →</button></div>
       {!!items&&!!counts.mine&&counts.mine>items.length&&<small>Suggestions use your first {items.length} tasks by due date.</small>}
       {more.map(t=><button className={css.upRow} key={t.id} onClick={()=>openTask(t.id)}>
        <span>{t.title}</span><time dateTime={t.dueDate.slice(0,10)} data-late={t.dueDate.slice(0,10)<today}>{dueLabel(t.dueDate,today)}</time>
       </button>)}
      </div>
     </>:<div className={css.nextTask}>
      <div className={css.taskWhen}>Your tasks</div>
      <h2>{hasOpen||review?'Nothing assigned to you':'No open tasks yet'}</h2>
      <p>{review?'Your team has reviews waiting. Open the list to see what needs checking.':
       hasOpen?'See what your team is working on in the inbox.':writable?'Start with one thing you need to do. Give it a name, choose who will do it and set a date.':'When your team adds tasks, you’ll see them in the inbox.'}</p>
      {review?<button className={css.primary} onClick={()=>openFolder('review')}>See waiting reviews →</button>:
       !hasOpen&&writable?<button className={css.primary} onClick={newTask}>Create your first task →</button>:
       <button className={css.primary} onClick={()=>openFolder('open')}>Open team inbox →</button>}
     </div>}
    </section>
    <section className={css.team} aria-label="Team overview">
     <h2>Across the team</h2>
     {([['overdue','Overdue','Past the team’s due date'],['review','Needs review','Files or decisions to check'],['gaps','Missing evidence','No independently approved file']] as const).map(([k,label,hint])=>
      <button key={k} onClick={()=>openFolder(k)}><b>{counts[k]??'…'}</b><span>{label}<small>{hint}</small></span><span aria-hidden="true">›</span></button>)}
     {!!counts.sources&&<button onClick={()=>openFolder('sources')}><b>{counts.sources}</b><span>Control follow-ups<small>{admin?'Open tasks from connected systems':'Checks assigned to you'}</small></span><span aria-hidden="true">›</span></button>}
     <button onClick={()=>openFolder('open')}>Open team inbox <span aria-hidden="true">→</span></button>
    </section>
   </div>}
 </>;
}
