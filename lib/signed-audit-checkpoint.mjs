import {createHash,createPublicKey,sign,verify} from 'node:crypto';
import {calculateAuditCheckpoint,verifyAuditCheckpoint} from './audit-integrity.mjs';
const VERSION='regpilot-signed-audit-v1';
const DIGEST=/^[a-f0-9]{64}$/;
const TOKEN=/^[A-Za-z0-9_-]{1,128}$/;
const FIELDS=['version','environment','organizationId','eventCount','lastEventId','hash','signedAt','keyId','previousReceiptHash','signature'];
function isDate(value){return typeof value==='string'&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;}
function publicKeyId(key){
 if(key?.type!=='public'||key.asymmetricKeyType!=='ed25519')throw Error('TRUSTED_PUBLIC_KEY_REQUIRED');
 return createHash('sha256').update(key.export({format:'der',type:'spki'})).digest('hex');
}
function payload(r){
 if(!r||r.version!==VERSION||!TOKEN.test(r.environment??'')||!TOKEN.test(r.organizationId??'')||
    !Number.isSafeInteger(r.eventCount)||r.eventCount<0||r.eventCount>50000||
    (r.eventCount===0?r.lastEventId!==null:!TOKEN.test(r.lastEventId??''))||!DIGEST.test(r.hash??'')||
    !isDate(r.signedAt)||!DIGEST.test(r.keyId??'')||
    (r.previousReceiptHash!==null&&!DIGEST.test(r.previousReceiptHash??'')))throw Error('INVALID_SIGNED_CHECKPOINT');
 return Buffer.from(JSON.stringify([VERSION,r.environment,r.organizationId,r.eventCount,r.lastEventId,
  r.hash,r.signedAt,r.keyId,r.previousReceiptHash]),'utf8');
}
function signatureBytes(r){
 if(!r||Object.keys(r).length!==FIELDS.length||FIELDS.some(k=>!Object.hasOwn(r,k))||
    typeof r.signature!=='string'||!/^[A-Za-z0-9_-]{86}$/.test(r.signature))throw Error('INVALID_SIGNATURE');
 const bytes=Buffer.from(r.signature,'base64url');
 if(bytes.length!==64||bytes.toString('base64url')!==r.signature)throw Error('INVALID_SIGNATURE');
 return bytes;
}
export function signedReceiptHash(r){
 return createHash('sha256').update(payload(r)).update(signatureBytes(r)).digest('hex');
}
function signedBy(r,publicKey,scope){
 return r.environment===scope.environment&&r.organizationId===scope.organizationId&&
  r.keyId===publicKeyId(publicKey)&&verify(null,payload(r),publicKey,signatureBytes(r));
}
function matches(events,r){
 return verifyAuditCheckpoint(events,{version:'regpilot-audit-v1',organizationId:r.organizationId,
  eventCount:r.eventCount,lastEventId:r.lastEventId,hash:r.hash});
}
/** Offline signer. Keep the private key outside the application/database. A trusted
 * prior receipt is required to extend an existing chain; never silently restart it. */
export function signAuditReceipt(events,scope,privateKey,{signedAt=new Date().toISOString(),previousReceipt=null,previousPublicKey=null}={}){
 if(privateKey?.type!=='private'||privateKey.asymmetricKeyType!=='ed25519')throw Error('SIGNING_KEY_REQUIRED');
 const publicKey=createPublicKey(privateKey);
 const checkpoint=calculateAuditCheckpoint(events,scope.organizationId);
 if(previousReceipt&&(!signedBy(previousReceipt,previousPublicKey??publicKey,scope)||
   !matches(events.slice(0,previousReceipt.eventCount),previousReceipt)||
   checkpoint.eventCount<=previousReceipt.eventCount||signedAt<previousReceipt.signedAt))throw Error('INVALID_CHAIN_EXTENSION');
 const receipt={...checkpoint,version:VERSION,environment:scope.environment,signedAt,
  keyId:publicKeyId(publicKey),previousReceiptHash:previousReceipt?signedReceiptHash(previousReceipt):null};
 return {...receipt,signature:sign(null,payload(receipt),privateKey).toString('base64url')};
}
/** Verify with a separately trusted public key and prior receipt, not a key
 * supplied by the untrusted receipt. No exception or record content escapes. */
export function verifySignedAuditReceipt(events,receipt,scope,publicKey,{previousReceipt=null,previousPublicKey=null}={}){
 try{
  if(!signedBy(receipt,publicKey,scope)||!matches(events,receipt))return false;
  if(!previousReceipt)return receipt.previousReceiptHash===null;
  return signedBy(previousReceipt,previousPublicKey??publicKey,scope)&&
   receipt.previousReceiptHash===signedReceiptHash(previousReceipt)&&
   receipt.eventCount>previousReceipt.eventCount&&receipt.signedAt>=previousReceipt.signedAt&&
   matches(events.slice(0,previousReceipt.eventCount),previousReceipt);
 }catch{return false;}
}
