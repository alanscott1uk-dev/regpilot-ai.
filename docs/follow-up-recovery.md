# Recovery for delayed follow-ups

An external check can finish successfully while its follow-up task is still waiting for a worker. RegPilot now separates those two outcomes. A retry works from the saved reading. It does not contact the provider, approve evidence or sign off a control.

## What an administrator sees

Open **My day** or **Control monitoring**. The recovery section appears when follow-ups need attention or there are recent retries. It refreshes once a minute while visible and when you return. Refresh pauses during confirmation so the selected item stays put.

| Status | What to do |
| --- | --- |
| Delayed | A follow-up has waited an hour past its scheduled attempt, equivalent to two ordinary worker intervals. Check the worker and connection. |
| Interrupted | The previous worker's lease expired. The next worker can take over. |
| Stopped | Read the reason. When offered, choose **Retry follow-up** and confirm. For unverified evidence, inspect the source and collect again. |
| Queued or Running | Wait for the worker. Closing the browser does not cancel the request. |
| Processed | Open the control tasks. A human may still need to fix the issue and verify recovery. |
| Cancelled | Review the connection, current owner and permissions before requesting another collection. |

The attention list has eight items per page. Recent retries show the last five active or recently finished entries. Finished entries stay visible here for a day. Each retry request checks the workspace, administrator, event version, active connection, current configuration, control, connection owner and retry allowance. The API rejects unsupported failures and evidence-integrity errors. A competing request cannot reset the same event twice.

## How the worker handles pressure

The dispatcher puts workspaces in least-recently-served order before checking which have eligible events. It stops once there is enough work for the available worker slots. The transaction locks the workspace lane before the event. A claim updates both with one token, preserving the one-active-event rule. The lease starts at the database update.

The claim uses the earlier of the worker deadline and a three-second local budget. The connection wait is capped at 800 ms. PostgreSQL uses transaction-local timeouts of at most 350 ms per lock acquisition and two seconds per statement. Tighter database settings take precedence. A late result detected inside the transaction rolls back the claim. These limits do not impose an absolute bound on operating system scheduling, network round trips or commit time.

Known contention defers the poll and leaves pending work available for the next one. The worker drains work it has already admitted. Unexpected database errors propagate. An unavailable final queue-health check fails the tick. A failed claim does not spend a delivery attempt. The scheduled worker reports only numeric timing and deferral fields alongside its existing summary.

| Field | Interpretation |
| --- | --- |
| maxAdmissionMs | Longest wait before the transaction callback entered, including connection acquisition |
| maxQueryMs | Longest time awaiting the claim SQL, including the client round trip |
| maxClaimMs | Longest complete claim attempt, including setup and transaction completion |
| poolDeferrals, lockDeferrals, statementDeferrals, deadlineDeferrals | Counts of waits that stopped admission, grouped by cause |

These maxima can come from different calls. Do not add or subtract them to estimate a single slow request. A high queue age can also include time before a worker ran. Repeated deferrals warrant investigation even when no follow-up has stopped.

## Verification on 28 December 2026

The earlier [monitoring work](monitor-recovery.md) recorded an 87.713-second maximum during parallel testing. The original run did not separate database waits, client scheduling and pool contention, so its cause remains unknown. The results below use disposable PostgreSQL 17 databases and synthetic records. They are not customer latency commitments.

A controlled lock test held a write-blocking table lock. The previous claim waited for the lock to clear. The revised worker deferred one poll, left the event and lease untouched, then processed it exactly once after release. Other tests exhausted a single-connection pool, forced a slow statement, returned a result after the deadline and injected unrelated database errors.

In a single measured query plan with refreshed statistics and 100,000 queued events, the eligibility check probed 250 workspaces before the change and one afterwards. PostgreSQL execution time for those samples was 8.88 ms and 0.98 ms. This excludes transaction setup, the client and provider work.

### Comparison on the same queue

The comparison used the fixture and assertions in `tests/automation-load.integration.test.ts` with the previous claim function from `8e09825` loaded alongside the revised function. Each run began with 100,000 events in 250 workspaces and refreshed statistics on the event, lane and connector tables. Up to 16 callers claimed work concurrently. A round took one job from each workspace. After one warm-up round per version, the first run repeated the sequence old, new, new, old five times. The second reversed that order. Each version handled 2,500 timed claims per run. The times include client calls and transaction costs but exclude subsequent processing.

| Run | Worker | Median | 95th percentile | 99th percentile | Maximum |
| --- | --- | ---: | ---: | ---: | ---: |
| Old first | Original | 43.6 ms | 410.2 ms | 684.5 ms | 816.1 ms |
| Old first | Revised | 21.2 ms | 52.9 ms | 96.7 ms | 178.4 ms |
| New first | Original | 20.8 ms | 48.4 ms | 67.5 ms | 88.3 ms |
| New first | Revised | 15.2 ms | 32.2 ms | 58.3 ms | 99.6 ms |

The median and 95th percentile improved in both comparisons. Three slow original rounds account for much of the difference in the first run. In the reverse order, the revised maximum was higher. Both runs preserved one claim per workspace per round with no duplicate event IDs. Together they exercised 10,000 timed claims and 1,000 warm-up claims. These figures describe how quickly a worker reserves a job when polling. A scheduled follow-up can still wait for the next worker interval.

Separate runs of the standard load test produced different results. With other suites running, the median changed from 217 to 35 ms, the 95th percentile from 526 to 657 ms and the maximum from 87,713 to 1,752 ms. With the test alone the respective values changed from 17 to 27 ms, 39 to 77 ms and 87 to 156 ms. The competing workloads, cache state and test timing differed between runs. The earlier stall has not been explained. Capture the worker timings alongside database and host telemetry on a representative installation before setting a service target.

### End-to-end checks

- A blocked poll deferred in 407 ms in the full suite. The subsequent poll processed the task once. Two administrators requesting the same retry concurrently produced one accepted request and one audit entry.
- A separate 16-slot run across 50 workspaces processed 1,000 events, including 50 interrupted claims. The test matched all 1,000 acknowledgements and 1,000 receipts to the expected events and readings across 250 assigned tasks.
- All 791 JavaScript and TypeScript unit tests and seven Python worker tests passed. Across 77 integration files, 270 tests passed and seven optional tests were skipped. The missing fixtures covered OPC UA, MQTT, three database receipt scenarios, infrastructure policy receipts and a live publication change.
- The production build, 47-page smoke test and packaged PDF and Word checks passed. The workspace journey passed at widths from 320 to 1,360 pixels. The new recovery scenario at 320 pixels covered cancelling the prompt, confirming a retry, reloading, processing and requiring a human to review the resulting task.
- A cold restore of generated PostgreSQL data and local evidence for two fictional workspaces preserved audit records, a decision, independent approval, completion after an Outlook retry and a weekly report. Access from the wrong workspace and changed file contents were rejected. Production backups and a live Microsoft tenant were outside this exercise.

Run the queue tests in an isolated disposable database with the project test environment. The targeted files are `tests/automation-queue.integration.test.ts`, `tests/automation-load.integration.test.ts` and `tests/automation-effects.integration.test.ts`. The comparison above used a temporary two-version harness. The regular load test exercises the checked-out code only. The browser journey is in `scripts/outlook-desk-journey.mjs`. Use `npm run test:recovery` for the independent restore rehearsal.
