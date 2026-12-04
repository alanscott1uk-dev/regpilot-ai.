// Opt-in, read-only deployment check. Never prints credentials or customer data.
import {PrismaClient} from '@prisma/client';
import {readFileSync} from 'node:fs';

if (process.env.REGPILOT_STAGING_PREFLIGHT !== 'true') process.exit(0);
if (!process.env.DATABASE_URL) throw new Error('Staging DATABASE_URL is missing');
const models = [...readFileSync(new URL('../prisma/schema.prisma', import.meta.url), 'utf8').matchAll(/^model (\w+) \{/gm)].map(m => m[1]);
const db = new PrismaClient();
try {
  const role = await db.$queryRaw`SELECT rolsuper, rolbypassrls, rolcreatedb, rolcreaterole FROM pg_roles WHERE rolname = current_user`;
  if (role.length !== 1 || Object.values(role[0]).some(Boolean)) throw new Error('Runtime role has excessive privileges');
  const tables = await db.$queryRaw`SELECT tablename, rowsecurity FROM pg_tables WHERE schemaname = 'public'`;
  for (const model of models) {
    if (!tables.some(t => t.tablename === model && t.rowsecurity)) throw new Error('Required private table or RLS missing');
    const checks = await db.$queryRaw`
      SELECT (has_table_privilege(current_user, format('public.%I', ${model}::text), 'SELECT')
        AND has_table_privilege(current_user, format('public.%I', ${model}::text), 'INSERT')
        AND has_table_privilege(current_user, format('public.%I', ${model}::text), 'UPDATE')
        AND has_table_privilege(current_user, format('public.%I', ${model}::text), 'DELETE')) AS runtime_access,
        has_table_privilege('anon', format('public.%I', ${model}::text), 'SELECT,INSERT,UPDATE,DELETE') AS anon_access,
        has_table_privilege('authenticated', format('public.%I', ${model}::text), 'SELECT,INSERT,UPDATE,DELETE') AS api_access`;
    if (!checks[0]?.runtime_access || checks[0].anon_access || checks[0].api_access) throw new Error('Private table grants are incorrect');
  }
  const monitoring = await db.$queryRaw`SELECT resources, tests FROM regpilot_verification.history ORDER BY collected_at DESC LIMIT 1`;
  if (monitoring[0]?.resources !== models.length || monitoring[0]?.tests !== models.length * 5) throw new Error('Staging monitoring inventory differs from application models');
  // Exercise actual generated Prisma mappings without returning stored data.
  await db.auditGrant.findFirst({select:{apiIssuerId:true,apiExpiresAt:true,apiLastUsedAt:true,apiKeyHash:true}});
  await db.$queryRaw`SELECT "licenceScope", "licenceRecord" FROM "Vendor" WHERE FALSE`;
  await db.organization.findFirst({select:{id:true,accountShortcuts:true}});
  await db.dispatchLane.findFirst({select:{organizationId:true,kind:true,leaseUntil:true}});
  await db.workerRun.findFirst({select:{slot:true}});
  await db.providerGate.findFirst({select:{generation:true,failureScopes:true}});
  await db.providerPermit.findFirst({select:{scopeHash:true}});
  await db.evidenceConnector.findFirst({select:{webhookVersion:true,eventRevision:true,collectedEventRevision:true}});
  await db.connectorControlLink.findFirst({select:{id:true,connectorId:true,controlId:true}});
  await db.automationEvent.findFirst({select:{id:true,eventKey:true,state:true}});
  await db.publicSourceFetch.findFirst({select:{key:true,payloadHash:true}});
  await db.regulatorySnapshot.findFirst({select:{sourceFetchedAt:true}});
  const dispatchTriggers=await db.$queryRaw`SELECT t.tgname,t.tgenabled
    FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND NOT t.tgisinternal AND
      ((c.relname='WatchSchedule' AND t.tgname='regpilot_source_dispatch_lane') OR
       (c.relname='EvidenceConnector' AND t.tgname='regpilot_connector_dispatch_lane') OR
       (c.relname='AutomationEvent' AND t.tgname='regpilot_automation_dispatch_lane'))`;
  if(dispatchTriggers.length!==3||dispatchTriggers.some(t=>!['O','A'].includes(t.tgenabled)))throw new Error('Required dispatch trigger missing or disabled');
  const isolation = await db.$queryRaw`SELECT has_schema_privilege(current_user, 'auth', 'USAGE') AS auth_access,
    has_table_privilege(current_user, 'public.organizations', 'SELECT') AS legacy_access`;
  if (isolation[0].auth_access || isolation[0].legacy_access) throw new Error('Runtime role can read unrelated data');
  // Legacy Supabase Data API tables have authenticated membership policies;
  // anon grants are unnecessary even when RLS currently rejects anonymous rows.
  const legacy = await db.$queryRaw`
    SELECT c.relname AS name,c.relrowsecurity AS rls,
      has_table_privilege('anon',c.oid,'SELECT') AS anon_read,
      has_table_privilege('anon',c.oid,'INSERT') AS anon_insert,
      has_table_privilege('anon',c.oid,'UPDATE') AS anon_update,
      has_table_privilege('anon',c.oid,'DELETE') AS anon_delete,
      has_table_privilege('authenticated',c.oid,'SELECT') AS auth_read
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public'
      AND c.relname IN ('evidence_upload_intake','organization_compliance_profiles')
    ORDER BY c.relname`;
  if(legacy.length!==2||legacy.some(row=>!row.rls||row.anon_read||row.anon_insert||
    row.anon_update||row.anon_delete||!row.auth_read))
    throw new Error('Legacy tenant Data API grants must deny anonymous access');
  console.log(`Staging database verified: ${models.length} private tables, RLS and restricted runtime role.`);
} catch (error) {
  console.error('Staging database preflight failed. Check connectivity, schema and runtime grants.');
  console.error('Database error category:', error?.code || error?.constructor?.name || 'unknown');
  if (error?.meta?.code) console.error('SQL state:', error.meta.code);
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
