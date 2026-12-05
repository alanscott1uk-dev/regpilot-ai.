import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateReadiness} from '../lib/server/readiness.mjs';
const working={database:'healthy',workspace:true,monitoring:'healthy',requireMonitoring:true};
test('authenticated readiness must fail closed on database, workspace or worker problems',()=>{
 assert.equal(evaluateReadiness(working).ready,true);
 assert.equal(evaluateReadiness({...working,database:'unavailable'}).ready,false);
 assert.equal(evaluateReadiness({...working,workspace:false}).ready,false);
 assert.equal(evaluateReadiness({...working,monitoring:'stale'}).ready,false);
 assert.equal(evaluateReadiness({...working,monitoring:'never-observed'}).ready,false);
 assert.equal(evaluateReadiness({...working,monitoring:'running'}).ready,true);
 assert.equal(evaluateReadiness({...working,monitoring:'inactive',requireMonitoring:false}).ready,true);
});
test('readiness reveals operational state codes, never raw runtime errors',()=>{
 const obj=evaluateReadiness({database:'UNTRUSTED_SECRET',workspace:false,monitoring:'not-running',requireMonitoring:true});
 assert.deepEqual(obj.problems,['DATABASE_UNAVAILABLE','WORKSPACE_UNCONFIGURED','MONITORING_UNHEALTHY']);
 assert.doesNotMatch(JSON.stringify(obj),/UNTRUSTED_SECRET/);
});
