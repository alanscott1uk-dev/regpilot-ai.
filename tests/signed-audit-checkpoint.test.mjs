import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {signAuditReceipt,verifySignedAuditReceipt,signedReceiptHash} from '../lib/signed-audit-checkpoint.mjs';
const scope={environment:'staging',organizationId:'tenant-one'};
const key=generateKeyPairSync('ed25519'),other=generateKeyPairSync('ed25519');
const events=[1,2,3].map(n=>({id:'event-'+n,organizationId:scope.organizationId,actorId:'user-one',action:'review',entityType:'Evidence',entityId:'doc-one',details:{n},createdAt:'2026-12-05T12:0'+n+':00.000Z'}));
const signedAt='2026-12-05T13:00:00.000Z';
const root=()=>signAuditReceipt(events.slice(0,2),scope,key.privateKey,{signedAt});
test('signatures verify only with the independently trusted key and environment/tenant scope',()=>{
 const r=root(),rows=events.slice(0,2);
 assert.equal(verifySignedAuditReceipt(rows,r,scope,key.publicKey),true);
 assert.equal(verifySignedAuditReceipt(rows,r,scope,other.publicKey),false);
 assert.equal(verifySignedAuditReceipt(rows,r,{...scope,environment:'production'},key.publicKey),false);
 assert.equal(verifySignedAuditReceipt(rows,r,{...scope,organizationId:'other'},key.publicKey),false);
});
test('modified records, signature metadata, missing rows and malformed receipts fail verification',()=>{
 const r=root(),rows=events.slice(0,2);
 for(const bad of [{...r,hash:'0'.repeat(64)},{...r,eventCount:1},{...r,signedAt:'2026-12-06T13:00:00.000Z'},{...r,signature:'x'.repeat(86)},{...r,unexpected:true},null])
  assert.equal(verifySignedAuditReceipt(rows,bad,scope,key.publicKey),false);
 assert.equal(verifySignedAuditReceipt([{...rows[0],details:{n:9}},rows[1]],r,scope,key.publicKey),false);
 assert.equal(verifySignedAuditReceipt(rows.slice(0,1),r,scope,key.publicKey),false);
});
test('a signed extension must retain the previous exact record prefix and link',()=>{
 const previousReceipt=root();
 const r=signAuditReceipt(events,scope,key.privateKey,{signedAt,previousReceipt});
 assert.equal(r.previousReceiptHash,signedReceiptHash(previousReceipt));
 assert.equal(verifySignedAuditReceipt(events,r,scope,key.publicKey,{previousReceipt}),true);
 assert.equal(verifySignedAuditReceipt(events,r,scope,key.publicKey),false);
 assert.throws(()=>signAuditReceipt(events.slice(0,2),scope,key.privateKey,{signedAt,previousReceipt}));
 assert.throws(()=>signAuditReceipt([{...events[0],details:{n:99}},...events.slice(1)],scope,key.privateKey,{signedAt,previousReceipt}));
 assert.throws(()=>signAuditReceipt(events,scope,key.privateKey,{signedAt:'2026-12-05T12:00:00.000Z',previousReceipt}));
});
test('rotation requires the separately trusted previous public key',()=>{
 const previousReceipt=root();
 assert.throws(()=>signAuditReceipt(events,scope,other.privateKey,{signedAt,previousReceipt}));
 const r=signAuditReceipt(events,scope,other.privateKey,{signedAt,previousReceipt,previousPublicKey:key.publicKey});
 assert.equal(verifySignedAuditReceipt(events,r,scope,other.publicKey,{previousReceipt,previousPublicKey:key.publicKey}),true);
 assert.equal(verifySignedAuditReceipt(events,r,scope,other.publicKey,{previousReceipt}),false);
});
