# Workspace reads and weekly results

## What changed

Reports used to join the same organisation-wide advisory lock as changes to a task. The queue could therefore make a teammate's dashboard as slow as the longest save ahead of it.

- The inbox, horizon workspace, My Day, review capacity, proposals, impact previews, decision receipts, trial reports and weekly timing views now use the same read path. PostgreSQL enforces read-only repeatable reads. Membership is checked in the snapshot and checked again on the primary before the service returns. Each query must still explicitly scope its rows to the organisation.
- Writers attempt to claim the workspace lock before invoking a callback. On contention they release the database connection, wait with bounded jitter and take a fresh transaction snapshot. The lock admission budget is 12 seconds. Serialisation retries remain separate. Effects outside the database belong outside retryable callbacks.
- Trial reporting groups events by run and batches role and file checks. Per-case and connector-specific validations remain in place. Work completion still uses its existing proof and permission checks.
- The weekly report uses the existing audit store. Starts are selected by workspace and date. Events are replayed in order with a previous-record hash. Evidence, members, tasks and completion receipts are read in batches. The report holds on an invalid history or a limit breach instead of displaying a subset. Limits are 1,000 starts and 10,000 related events per week. Hashes support consistency checks. They do not provide independent signatures.

## How to measure a task

1. Record the previous method, active duration, output and corrections in a document on a separate task. Have the file independently reviewed.
2. As the assigned worker, open an unstarted task and choose **Time this task**. Select the baseline and record the same scope. Starting the clock and starting the task commit together.
3. Pause for waiting and resume for work. Complete the task with its own independent evidence. Record corrections and explain pauses. A withdrawal remains in the original week.
4. Another administrator opens **Weekly results**, chooses pending work and checks the baseline, output and time boundaries. Acceptance verifies the stored bytes again and binds the decision to that completion. A mismatched result should be rejected.
5. Review or export the full week. Administrators see the organisation. Other users see their own comparisons. The export includes task titles and identifiers and should be handled as workspace data.

Each task stays in its London start week. The difference is the sum of the recorded earlier durations minus the sum of measured active durations, including slower tasks. A positive result is withheld if any comparison is incomplete, invalid, withdrawn, rejected or required more corrections. Prior weeks may change as reviews finish or evidence changes. The report checks current file metadata against the approval record. It does not download all file bytes on each refresh.

This describes the tasks people chose to time. Manual baseline values, pauses and correction counts can be wrong. Neither the result nor a good pilot demonstrates labour cost savings, general accuracy or a lead over a competing product.

## Reproducing the local checks

Use a disposable local PostgreSQL test database with the repository schema, including dispatch triggers for queue tests. Keep the workload and pool size identical for both builds. Run the contention script from this change against the previous implementation at `5350dfd` and against the new implementation.

```sh
node --import tsx scripts/benchmark-workspace-contention.ts
node --import tsx --test tests/work-week.test.ts
node --import tsx --test --test-concurrency=1 tests/workspace-snapshot.integration.test.ts tests/work-measurement.integration.test.ts tests/automation-load.integration.test.ts tests/automation-queue.integration.test.ts tests/trial-support.integration.test.ts
npm run test:recovery
```

The contention script warms four reads, holds a writer open for 450 ms and measures five rounds. The recovery command creates its own cluster and local file store. All reported data below came from local synthetic tests.

| Check | Result |
|---|---|
| Original contention run | 0 of 20 reads finished before release. Median 473 ms, p95 490 ms |
| First run after isolation | 20 of 20. Median 10 ms, p95 20 ms |
| Repeat after integration | 20 of 20. Median 13 ms, p95 23 ms |
| Simultaneous updates | All 24 changes to one record retained |
| Dispatch under load | 100,000 queued across 250 organisations. 16 claimers made 2,500 distinct claims in 10 fair rounds. Two local p95 values were 20 ms and 32 ms |
| Restore | Two files and two synthetic organisations. The approved weekly report and decision survived. Cross-tenant access and changed bytes were rejected |

## Open production questions

These tests exclude the browser network path, hosted connection pool, production object storage and real customer load. The dispatch test claims a sample of the queue. End-to-end execution and delivery need separate measurement. Writes within one workspace remain serialised. The audit projection is bounded and will need a dedicated reporting store if real volumes approach its limits.

Before making availability or recovery claims, repeat the tests on an isolated hosted deployment with production-like data volumes. Measure connection waits, write retries, p95 and p99 request times, and the oldest pending event during a provider outage. Restore a hosted backup and object versions into a separate environment, then measure data loss and time to recover. Run independently observed comparisons on representative customer work before generalising the weekly figures.
