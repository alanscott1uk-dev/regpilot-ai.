import {Prisma} from '@prisma/client';
import {db} from './db';
import type {AuthorizedContext} from './authorization';
import {IntelligenceError} from './workspace-error';

export class DatabaseContention extends IntelligenceError {
 constructor(){super("Another transaction changed these records. Try again.",409);}
}
class WorkspaceLockBusy extends Error{}
type IsolationMode='workspace'|'leased-connector';
// The connector row and its owner/control are locked explicitly. Each connector transaction
// reads one consistent tenant snapshot without serializable predicate conflicts on other tenants' inserts.
// Never take its snapshot while waiting on a previous writer for the same organisation.
export async function transaction<T>(ctx:AuthorizedContext|Pick<AuthorizedContext,'organizationId'>,fn:(tx:Prisma.TransactionClient)=>Promise<T>,serializationAttempts=3,mode:IsolationMode='workspace'):Promise<T> {
  const lockDeadline=performance.now()+12000;
  let waits=0;
  for(let attempt=0;attempt<serializationAttempts;attempt++) {
    try {return await db.$transaction(async tx => {
      const [slot]=await tx.$queryRaw<{locked:boolean}[]>`SELECT pg_try_advisory_xact_lock(hashtextextended(${ctx.organizationId}, 0)) AS locked`;
      if(!slot?.locked)throw new WorkspaceLockBusy();
      return fn(tx);
    },{isolationLevel:mode==='leased-connector'?"RepeatableRead":"Serializable",maxWait:5000,timeout:12000});}
    catch(e) {
      if(e instanceof WorkspaceLockBusy){
        const remaining=lockDeadline-performance.now();
        if(remaining<=0)throw new DatabaseContention();
        // Release the connection while waiting. A new transaction gets a fresh snapshot.
        const delay=Math.min(160,12*2**Math.min(waits++,4));
        await new Promise(resolve=>setTimeout(resolve,Math.min(remaining,delay*(.5+Math.random()*.5))));
        attempt--; // No callback ran. Retry admission with a new snapshot.
        continue;
      }
      if(!(e instanceof Prisma.PrismaClientKnownRequestError))throw e;
      if(e.code==='P2002'){
        if(attempt+1<serializationAttempts)continue;
        throw new IntelligenceError("Another change was saved at the same time. Refresh and retry.",409);
      }
      const sqlState=String(e.meta?.code??'');
      if(e.code==='P2034'||(e.code==='P2010'&&['40001','40P01'].includes(sqlState))){
        if(attempt+1>=serializationAttempts)throw new DatabaseContention();
        const delay=Math.min(250,8*2**attempt);
        await new Promise(resolve=>setTimeout(resolve,delay/2+Math.random()*delay));
        continue;
      }
      throw e;
    }
  }
  throw new IntelligenceError("Unable to save this change",409);
}
