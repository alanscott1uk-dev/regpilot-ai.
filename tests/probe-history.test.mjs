import test from 'node:test';
import assert from 'node:assert/strict';
import {compareProbeHistory} from '../lib/regulatory/probe-history.mjs';
const when='2026-11-12T01:00:00Z',later='2026-11-12T07:00:00Z',row={id:'source',url:'https://www.gov.uk/example',state:'text-retrieved',textHash:'a'.repeat(64)};
test('first capture is a baseline; repeat and changed hashes remain distinct',()=>{
 const first=compareProbeHistory([row],null,when);assert.equal(first.comparison.changes[0].state,'BASELINE');
 assert.equal(compareProbeHistory([row],first.history,later).comparison.changes[0].state,'UNCHANGED');
 assert.equal(compareProbeHistory([{...row,textHash:'b'.repeat(64)}],first.history,later).comparison.changes[0].state,'CONTENT_CHANGED');
});
test('outages preserve the last good hash, so recovery cannot hide changes',()=>{
 const first=compareProbeHistory([row],null,when);
 const outage=compareProbeHistory([{...row,state:'unavailable',textHash:null}],first.history,later);
 assert.equal(outage.comparison.changes[0].state,'UNAVAILABLE');assert.equal(outage.history.sources[0].lastGoodHash,row.textHash);
 const recovered=compareProbeHistory([{...row,textHash:'b'.repeat(64)}],outage.history,'2026-11-13T01:00:00Z');
 assert.equal(recovered.comparison.changes[0].state,'CONTENT_CHANGED');assert.equal(recovered.comparison.changes[0].recoveredAfterOutage,true);
});
test('new URL, invalid/future cache and absent baseline are never unchanged',()=>{
 const first=compareProbeHistory([row],null,when);
 for(const previous of [null,{...first.history,checkedAt:'2099-01-01'}, {...first.history,sources:[{...first.history.sources[0],url:'https://elsewhere.invalid'}]}, {...first.history,sources:[{...first.history.sources[0],lastGoodHash:'invalid'}]}])assert.equal(compareProbeHistory([row],previous,later).comparison.changes[0].state,'BASELINE');
});

test('manual refresh preserves the last retrieved bytes and date without recording another attempt',()=>{
 const first=compareProbeHistory([row],null,when);
 const manual=compareProbeHistory([{...row,state:'manual-refresh',textHash:null}],first.history,later);
 assert.deepEqual(manual.history.sources,first.history.sources);
 assert.equal(manual.comparison.counts.MANUAL_REFRESH,1);
 assert.equal(manual.comparison.counts.UNAVAILABLE,0);
 assert.equal(manual.comparison.changes[0].currentHash,null);
});

test('publication format switches and changes beyond bounded excerpts are distinct from text changes',()=>{
 const api={...row,captureMethod:'content-api',detailsHash:'b'.repeat(64)};
 const a=compareProbeHistory([api],null,when);
 const missed=compareProbeHistory([{...api,state:'unavailable',textHash:null}],a.history,later);
 const b=compareProbeHistory([{...api,detailsHash:'c'.repeat(64)}],missed.history,'2026-11-13T01:00:00Z');
 assert.equal(b.comparison.counts.DETAILS_CHANGED,1);
 assert.equal(b.comparison.changes[0].recoveredAfterOutage,true);
 const different=compareProbeHistory([{...row,captureMethod:'published-html',textHash:'f'.repeat(64)}],a.history,later);
 assert.equal(different.comparison.counts.CAPTURE_CHANGED,1);
 assert.equal(different.comparison.counts.CONTENT_CHANGED,0);
 assert.equal(compareProbeHistory([api],a.history,later).comparison.counts.UNCHANGED,1);
});
