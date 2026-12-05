import test from 'node:test';
import assert from 'node:assert/strict';
import {calculateAuditCheckpoint,verifyAuditCheckpoint} from '../lib/audit-integrity.mjs';
const org='tenant-one';
const events=[
 {id:'001',organizationId:org,actorId:'user-1',action:'evidence.uploaded',entityType:'Evidence',entityId:'ev-1',details:{b:2,a:1},createdAt:'2026-12-04T10:00:00.000Z'},
 {id:'002',organizationId:org,actorId:'user-2',action:'evidence.reviewed',entityType:'Evidence',entityId:'ev-1',details:{approved:true},createdAt:'2026-12-04T10:01:00.000Z'},
];
test('audit checkpoint hashes are canonical, deterministic and tenant scoped',()=>{
 const receipt=calculateAuditCheckpoint(events,org);
 assert.equal(receipt.eventCount,2);assert.match(receipt.hash,/^[a-f0-9]{64}$/);
 assert.ok(verifyAuditCheckpoint(events,receipt));
 assert.equal(calculateAuditCheckpoint([{...events[0],details:{a:1,b:2}},events[1]],org).hash,receipt.hash);
 assert.ok(!verifyAuditCheckpoint([{...events[0],details:{a:1,b:3}},events[1]],receipt));
 assert.ok(!verifyAuditCheckpoint([events[0]],receipt));
});
test('audit verifier rejects reordered, duplicate and cross-tenant records',()=>{
 for(const invalid of [[events[1],events[0]],[events[0],events[0]],[{...events[0],organizationId:'tenant-two'},events[1]]])
  assert.throws(()=>calculateAuditCheckpoint(invalid,org));
 assert.equal(verifyAuditCheckpoint(events,{...calculateAuditCheckpoint(events,org),hash:'bad'}),false);
});
