import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

test('legacy staging Data API tables deny anonymous access without breaking member policies',()=>{
 const migration=readFileSync(new URL('../prisma/releases/20261204_revoke_anon_sensitive_legacy_grants.sql',import.meta.url),'utf8');
 const preflight=readFileSync(new URL('../scripts/check-staging-database.mjs',import.meta.url),'utf8');
 for(const table of ['evidence_upload_intake','organization_compliance_profiles']){
  assert.ok(migration.includes(`REVOKE ALL ON TABLE public.${table} FROM anon;`));
  assert.ok(preflight.includes(table));
 }
 assert.ok(preflight.includes('row.anon_read||row.anon_insert'));
 assert.ok(preflight.includes('!row.auth_read'));
 assert.doesNotMatch(migration,/REVOKE\s+ALL[^;]*FROM\s+authenticated/i);
});
