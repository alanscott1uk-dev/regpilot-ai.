import {db} from './db';
import {monitoringEnabled} from './monitoring-service';
import {connectorsEnabled} from './connector-service';
import {outboundIntegrationsEnabled} from './integration-delivery-events';
import {assessQueueHealth,type QueueObservation} from './queue-health.mjs';

/** Snapshot of scheduled work and durable outboxes. This is an operator-only
 * aggregate; intentionally no organisation IDs, provider names or payloads.
 * Ready age is measured from the scheduled retry/due time, not creation time,
 * so a provider's deliberate backoff does not count as overdue work. */
export async function queueOperationalHealth(now=new Date()){
 if(!Number.isFinite(now.getTime()))throw Error('INVALID_OBSERVATION_TIME');
 const rows=await db.$queryRaw<QueueObservation[]>`
 WITH clock AS (SELECT (${now.toISOString()}::timestamptz AT TIME ZONE 'UTC') AS at),
 kinds(kind) AS (VALUES ('sources'),('connectors'),('automations'),('deliveries')),
 jobs AS (
  SELECT 'sources' AS kind,"nextCheckAt" AS due_at,"leaseUntil" AS lease_until,
   "leaseToken" IS NOT NULL OR "leaseUntil" IS NOT NULL AS claimed,false AS dead
  FROM "WatchSchedule" WHERE enabled
  UNION ALL
  SELECT 'connectors',"nextRunAt","leaseUntil","leaseToken" IS NOT NULL OR "leaseUntil" IS NOT NULL,false
  FROM "EvidenceConnector" WHERE enabled
  UNION ALL
  SELECT 'automations',"availableAt","leaseUntil",state='PROCESSING' OR "leaseToken" IS NOT NULL OR "leaseUntil" IS NOT NULL,state='DEAD'
  FROM "AutomationEvent" WHERE state IN ('PENDING','PROCESSING','DEAD')
  UNION ALL
  SELECT 'deliveries',"availableAt","leaseUntil",state='SENDING' OR "leaseToken" IS NOT NULL OR "leaseUntil" IS NOT NULL,state='DEAD'
  FROM "IntegrationDelivery" WHERE state IN ('PENDING','SENDING','DEAD')
 ), classified AS (
  SELECT j.*,clock.at,
   CASE WHEN dead THEN 'dead'
    WHEN lease_until>clock.at THEN 'running'
    WHEN claimed THEN 'expired'
    WHEN due_at>clock.at THEN 'scheduled'
    ELSE 'ready' END AS status
  FROM jobs j CROSS JOIN clock
 )
 SELECT k.kind,
  count(*) FILTER (WHERE j.status='ready') AS ready,
  count(*) FILTER (WHERE j.status='scheduled') AS scheduled,
  count(*) FILTER (WHERE j.status='running') AS running,
  count(*) FILTER (WHERE j.status='expired') AS expired,
  count(*) FILTER (WHERE j.status='dead') AS dead,
  coalesce(floor(max(extract(epoch FROM (j.at-j.due_at))*1000) FILTER (WHERE j.status='ready')),0)::bigint AS "oldestReadyAgeMs",
  greatest(0,coalesce(floor(max(extract(epoch FROM (j.at-coalesce(j.lease_until,j.due_at)))*1000) FILTER (WHERE j.status='expired')),0))::bigint AS "oldestExpiredAgeMs"
 FROM kinds k LEFT JOIN classified j ON j.kind=k.kind GROUP BY k.kind`;
 return assessQueueHealth(rows,{
  sources:monitoringEnabled(),connectors:connectorsEnabled(),
  automations:connectorsEnabled(),deliveries:outboundIntegrationsEnabled()
 },now);
}
