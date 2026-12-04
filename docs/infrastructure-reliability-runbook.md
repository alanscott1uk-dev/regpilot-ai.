# RegPilot infrastructure reliability and release gate

**Status (2026-12-04): engineering hardening; not a declaration of production readiness.**
RegPilot serves multi-sector UK and international organisations. A passing build, framework count,
integration inventory or healthy DB status alone is **not** evidence of continuous operational service.

## Current deployment boundaries

- `regpilot-ai-qnx6` (Vercel) serves the application; the verified production public Supabase
  URL points at project `xssagrwjhuphdiuursfl`.
- Production Supabase `xssagrwjhuphdiuursfl` and staging `oellqijznylgpbwyvlde` are
  **separate databases**. Both were active on 2026-12-04; uptime guarantees have not been verified.
- Production contains 103 public tables and staging contains 113. Staging-only legacy tables
  and MyCSF tables are not automatically approved for production migration.
- **Do not claim HITRUST/MyCSF support** beyond preparation until commercial rights, assessment
  access and test evidence exist.
- Preview feature flags are not proof of production monitoring. Production deployment is subject
  to a tested, reviewed release from the intended Git revision.

## 1. Production reliability

- Before onboarding real customers: upgrade to a **non-pausing, approved paid production database**,
  verify billing cap, backup policy, data residency, and separately funded staging requirements.
- Configure alert delivery to a monitored on-call destination, not merely GitHub Actions failed status.
- Validate production readiness with live DB checks, auth, API calls, evidence upload/download,
  disabled-state behaviour, and scheduled work end-to-end without personal/patient data.
- Keep the last validated production build available for rollback; do not promote preview builds
  with different environment variables.

## 2. Durable continuous monitoring

- Use existing persisted `WorkerRun`, `WatchSchedule`, `DispatchLane`, connector and
  integration-delivery queues. Their presence must not be confused with verified recurring execution.
- The worker watchdog fails on stale/missing successful runs, failed or interrupted slots,
  source/connector attention, dead deliveries and invalid payloads.
- Configure monitoring escalation for **no successful run within 90 minutes** for half-hourly
  workers, and separate freshness alarms for public regulatory sources.
- Preserve original evidence timestamps and stale status; never fabricate a fresh check after
  upstream HTTP failure or a prior published artifact.

## 3. Tenant and customer isolation

- Keep all customer Prisma tables behind RLS and without anonymous or authenticated
  direct Data API grants. Server code must enforce organisation-bound authorisation.
- Staging-only legacy tables that serve authenticated members must deny anonymous grants.
- Verify cross-organisation isolation for reads, writes, queue claims, evidence object keys,
  signed downloads, callbacks, webhook identity, and restoration from backup.
- Use a separate encrypted key/secret boundary per environment; never put service-role keys
  in `NEXT_PUBLIC_*` or CI artifacts.

## 4. Tamper-evident audit evidence

- Preserve provenance, timestamp, source revision, actor, review decision and
  immutable object checksum across every consequential action.
- Existing audit-event rows and evidence checksum tests are **not equivalent** to a
  signed, externally anchored, append-only ledger. Before regulated use, implement
  independent audit-hash checkpoints, access-controlled retention and verification of
  historical exports; prove update/delete attempts cannot silently erase records.
- Keep human review and approval separate from generated AI suggestions.

## 5. Scalable, fair work execution

- Keep queue leases, idempotent invocation keys, provider budgets, tenant fairness,
  and the bounded 1–8 worker-slot capacity. Capacity increases require **each**
  new slot to prove its own heartbeat.
- Alert on queue age, retries, dead-letter events, per-tenant bottlenecks and upstream
  credential failures. Exercise a multi-tenant load fixture before increasing worker slots.
- Prioritise indexes with observed latency, query plans and table growth; the database
  advisor's 200+ foreign-key warnings do not justify blindly creating all indexes.

## 6. Disaster recovery

- Weekly GitHub Actions synthetic recovery drills restore a disposable PostgreSQL
  instance and evidence fixture, verify checksum, authorisation and cross-tenant denial,
  and upload a short-lived artifact. **This does not test a real Supabase backup.**
- Define separate production database, object storage and encryption-key backups with
  retention, encryption, restore responsibility and off-site failure-mode coverage.
- **Proposed pilot objectives** (not promises): RPO at most 24 hours and RTO at most
  4 hours; adjust only after verifying backup schedule and real restore drills.
  More demanding customers may require PITR, high availability and shorter targets.
- Run a scheduled restore into isolated infrastructure; measure elapsed recovery time,
  consistent evidence hashes, regulatory audit events and tenant isolation.
- Record rollback of **code and DB schema** separately; never run destructive reverse
  migrations automatically.

## Release check

1. CI dependency audit: no unresolved high/critical advisories for release paths.
2. Unit, integration, worker isolation, RLS and synthetic recovery tests pass.
3. Signed/tested image or deployment commit reviewed for intended production environment.
4. Staging source freshness and independent heartbeat monitoring succeed on repeated runs.
5. Production non-pausing database and object store, monitored alert channel and tested
   backups are verified. No paid upgrade or production data migration without budget approval.
6. Controlled rollout, smoke test, rollback record and on-call acknowledgement retained.

**Known blockers:** production paid plan and alert delivery not configured;
production/staging schema difference; previous public-source collector rate limiting and
stale publisher data; Auth leaked-password protection disabled; dependency-security CI
and real-customer recovery evidence require verification.
\n## Additional executable controls introduced in the hardening branch\n\n- Secret-protected `GET /api/internal/readiness` checks PostgreSQL connectivity and workspace\n  configuration; set `REGPILOT_REQUIRE_MONITORING_READY=true` in the approved production\n  environment to additionally fail when automated monitoring is not healthy. Configure\n  an external monitor with a secure bearer token before treating this as an uptime alert.\n- `lib/audit-integrity.mjs` calculates a canonical, tenant-scoped SHA-256 chain over\n  supplied audit records and verifies it against a separately preserved checkpoint.\n  **This does not prevent an administrator modifying the database and recomputing a root.**\n  Real tamper-evidence still requires independently retained/signed checkpoints and\n  append-only retention policy, with an authorised production implementation.\n