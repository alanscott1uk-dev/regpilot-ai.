# External queue health probe

Use scripts/check-operations-health.mjs from an approved monitoring host after
the matching operations-health API has been deployed. The probe makes one
bounded HTTPS GET, rejects redirects, verifies the expected active queues,
checks observation freshness (two minutes), recomputes queue health from
the response metrics, and exits nonzero on an incident. It logs only safe
diagnostic codes. The probe checks the reported metrics, not independent access
to the database; it cannot detect a server deliberately fabricating all metrics.

Set these values in the approved monitoring environment, not in source control:
- REGPILOT_OPERATIONS_HEALTH_URL: exact trusted HTTPS URL ending in
  /api/internal/operations-health.
- REGPILOT_OPERATIONS_HEALTH_SECRET: separate, random read-only credential
  matching the deployed endpoint; never share a job-invocation secret.
- REGPILOT_OPERATIONS_EXPECTED_QUEUES: comma-separated active queues explicitly
  approved for that deployment (sources, connectors, automations, deliveries).

Run node scripts/check-operations-health.mjs. Connect its exit status and safe
diagnostics to the independently managed alert service. Run every five minutes
only after the monitored deployment, expected queue list, credential and alert
destination are tested. Alert delivery, escalation ownership, independent
availability checks and sustained live performance are not configured by this
commit. Do not claim production incident coverage on the strength of fixtures.
