# Verify recovery in My Day

RegPilot already created follow-up tasks when a connection reported a problem. In a local reproduction with an active failed access check, an independently approved PDF made the task eligible for completion. That left the person signing off to reconcile the task with a separate monitoring screen.

## What changed

| Reference | What the vendor describes | Change in RegPilot |
| --- | --- | --- |
| [Vanta Tests](https://help.vanta.com/en/articles/11345374-the-tests-page) | A result links to instructions, history and related tasks. | The assigned person sees failed and missing checks, suggested actions, dates and linked readings on the task. |
| [Drata Test Now](https://help.drata.com/en/articles/12418345-conditions-that-affect-fix-now-and-test-now-button-visibility) | Retesting is available under specific conditions. | An authorised administrator can queue another collection directly from the task, subject to the existing worker and provider limits. |
| [Cyberday Taskbook](https://www.cyberday.ai/help-articles/taskbook-instructions) | Personal tasks and reminders in Teams help route outstanding work. | My Day links to open follow-ups for the member or team. An assigned editor can choose an administrator and open a private [Teams draft](https://learn.microsoft.com/en-ca/microsoftteams/platform/concepts/build-and-test/deep-link-teams) with a link to that task. |
| [Secureframe Due soon](https://support.secureframe.com/en/articles/18303161-due-soon-and-the-due-soon-window-replacing-at-risk-and-the-tolerance-window) | Advance notice of expiring upload evidence is separate from failed tests. | Connected readings have a visible deadline and a final-hour warning on a passing task. A failure blocks sign-off immediately. |

These are public descriptions of selected workflows, reviewed on 28 December 2026. No relative speed, accuracy or adoption claim follows from them. The Teams handoff is user initiated. There is no automatic messaging or automatic repair of external systems.

## Try it

1. In an enabled pilot workspace, open **My day → Control follow-ups**. The count covers open work, including changes that still need a person to review them. Administrators see the team queue. Staff see their assigned follow-ups.
2. Open the task and read **Latest control check**. Fix the listed problem in the source. When there are more than five findings, open **Control monitoring** for the rest. A missing reading or lost permission needs attention even when the previous file was approved.
3. Choose **Check again** as an administrator, or ask one in Teams. The draft includes the selected work address, generic request and a workspace task link. It excludes file contents, check values and access credentials. Confirm that the workplace address matches the intended Teams account before sending.
4. Wait for the configured worker to collect the result. The open task checks for changes every 30 seconds while visible and on return. Unsaved edits trigger a prompt before loading an update. A successful request alone leaves the task unresolved.
5. Once the checks pass, complete the existing evidence review and confirm the outcome. Inspect or download the completion record. A separate reviewer must still decide whether the fix was effective for a linked quality case.

## Decision boundaries

- Only automated connector follow-ups enter this check. The specialist leaver workflow still handles its own verification. Existing proof and exception rules for other work are unchanged.
- Both normal completion and the older status route require a current technical pass. A rationale for missing paperwork cannot waive a failed reading. Closing through the older route adds an audit entry. The downloadable verified receipt belongs to the evidence completion workflow.
- The server checks the current organisation, enabled control link, connection owner and availability, pending events, latest run and collection record, signal and result hashes, configuration, source timestamps and collection interval. Logger checks also require current instrument evidence. New follow-ups carry an original target reference. Earlier tasks with linked readings use their collection records to establish the target. Old collection failures with no original reading or target reference only have the current connection and control as a baseline.
- Changing the target or dropping previously failed checks cannot establish recovery. Collect again after restoring the original scope. The server verifies the selection again after retrieving the supporting files. Passing checks never close a task automatically.
- A completion record retains the exact reading, target fingerprint, check coverage and validity window. Completed-work review checks for changed scope, damaged records or a new issue when opened. A new healthy sample for the same checks alone creates no review finding. Prior signed records are preserved. A technical pass says nothing about wider legal sufficiency.

## Verification

Use disposable PostgreSQL and fictional records. Run the existing unit and integration suites with `npm test` and `npm run test:integration`. The targeted cases live in `tests/monitor-completion.integration.test.ts` and `tests/capa.integration.test.ts`. They include a later failure during file verification, delayed data, missing history, shared-control relinking, lost permission, replay and regression after sign-off.

The production browser rehearsal in `scripts/outlook-desk-journey.mjs` uses local identities, storage, scanning and injected provider readings. It intercepts the Teams draft before browser navigation and follows the RegPilot link locally. The worker still needs to be running in any real installation. No schema migration or new provider permission is required.

For a separate usability study, give first-time participants the same fictional incident in both products. Record time to identify the failing check, time to a verified resolution, wrong-recipient attempts, premature sign-offs and requests for help. Keep provider wait time separate from hands-on time and retain unsuccessful attempts.

## Local test results on 28 December 2026

- The original failed-reading example incorrectly returned ready with an approved file. Both sign-off paths now rejected this combination. A linked quality case also remained open when an alarm failed again between task sign-off and independent review.
- All 790 unit tests passed. The 77 integration files ran in six isolated database groups. Of 273 cases, 266 passed and seven optional checks were skipped. The missing fixtures covered OPC UA, MQTT, three database receipt cases, infrastructure policy receipts and a live publication run.
- The production build passed. The local 47-page smoke test initially reached its six-second request timeout during parallel testing and passed in isolation with the same limit. PDF and Word package checks and an isolated generated-data restore also passed.
- The browser ran the Outlook workflow at 320, 390, 768, 1,024 and 1,360 pixels. The new follow-up scenario used 320, 390 and 1,360 pixels, including scoped automated accessibility checks. It checked a Teams draft and followed its local task link. No live Microsoft tenant or customer data was used.

### Dispatch latency

With 100,000 queued events across 250 fictional organisations, 16 concurrent claimers took 2,500 jobs without a duplicate. Each scenario measures the time to claim a job. It excludes provider execution.

| Test conditions | Median | 95th percentile | Slowest claim |
| --- | ---: | ---: | ---: |
| Concurrent database suites on the same host | 217 ms | 526 ms | 87,713 ms |
| Queue test alone | 17 ms | 39 ms | 87 ms |

Both runs passed the project's 2,000 ms threshold for the 95th percentile. The slowest concurrent claim remains unexplained. Capture worker scheduling, database lock waits and pool wait times together on a representative host before setting a customer response-time target.
