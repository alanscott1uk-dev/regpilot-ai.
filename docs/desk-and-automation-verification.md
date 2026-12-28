# My day and automation recovery

Local verification on 28 December 2026 against branch base b387b6c. All records were synthetic.

## What a team member sees

Open **My day** from the workspace or go directly to `/team/desk`. Suggestions use the first page of your open assignments, sorted by due date. The first step you can take comes first. The page shows up to three tasks and keeps earlier handoffs visible. **View all** opens the full paginated list. Dates follow the workspace UTC convention. Team counts can overlap.

The search box recognises a small set of common phrases such as “upload proof” and “turn an email into a task”. The suggestions are local shortcuts. Choosing a suggestion opens a view or draft. Pressing Enter searches tasks. Review, upload, import and completion keep their existing permission checks and confirmations. A connected reading describes what was recorded at the time. Open the monitor to check for newer readings.

## Automated checks

The targeted run passed 60 unit and HTTP checks and 33 PostgreSQL integration checks. Strict TypeScript checking covered the Desk, operations entry, work API and changed test paths. The complete repository build and hosted tenant rollout remain separate.

| Check | Result |
| --- | --- |
| Chromium preview | The review, completion, creation, file navigation, Outlook draft, monitor and search journeys ran at 320, 390, 768, 1024 and 1360 CSS pixels wide. Connections and data were simulated. |
| Additional screen states | Empty workspace, viewer guidance and failed read followed by retry passed at 360 pixels. |
| Automated accessibility scan | axe found no violations under the selected WCAG 2.0 and 2.1 A and AA rules on My day, task and create views at 390 and 1360 pixels. Manual assistive technology testing remains open. |
| Worker process exit | The child exited after writing a task and its observation, before commit. Nothing partial survived. The next batch after simulated lease expiry produced one task, one observation receipt and one acknowledgement from a single collection. |
| Lost ownership | Changing the workspace token blocked the stale worker. Expiry during a reaction rolled back the effects, audit and acknowledgement together. |
| End-to-end database reactions | 50 workspaces, 250 control and connector pairs, four failing checks each. Four runners with four slots each processed 1,000 events including 50 expired claims. Results matched all 250 expected tasks, owners, 1,000 receipts and 1,000 acknowledgements. The timed drain took 4.621 seconds on this host. |
| Dispatch only | The older test seeded 100,000 events and checked 2,500 claims across 250 workspaces with 16 concurrent claimers. The observed 95th percentile was 24 ms. This test marks claims done directly. |

The reaction test starts with committed synthetic connector runs. Provider calls, real tenant latency, backup recovery, business time savings and comparative product performance are outside these measurements. The crash test advances both test lease timestamps. Production keeps the existing 60-second lease and requires the next worker invocation.

## Reproduction

Use a disposable local PostgreSQL 17 database with the project schema and dispatch triggers installed. The queue tests require exclusive use of that database. Run from the repository root.

```sh
node --import tsx --test tests/desk-guide.test.ts tests/desk-services.test.ts tests/work-hub.test.mjs tests/cron-tick.test.mjs tests/morning.test.ts tests/work-week.test.ts tests/automation-http.test.ts tests/queue-health.test.mjs tests/work-hub-http.test.ts

node --import tsx --test --test-concurrency=1 tests/automation-effects.integration.test.ts tests/automation-load.integration.test.ts tests/automation-queue.integration.test.ts tests/work-hub.integration.test.ts tests/morning.integration.test.ts tests/work-completion.integration.test.ts tests/workspace-snapshot.integration.test.ts tests/action-review.integration.test.ts tests/work-measurement.integration.test.ts
```

## Independent pilot still needed

Give new operators a fictional supplier agreement, a colleague’s pending review, an already assigned follow-up and a dated email. Ask them to identify their first action, explain who can approve the file, finish the eligible task and create one assigned follow-up from the email. Repeat a matched scenario in their existing tool, alternating the order between participants. Record first-attempt completion, help requests, elapsed time, owner and due-date errors, duplicate tasks and invalid approvals. Include abandoned attempts. Have a second reviewer check the saved records before publishing any comparison.
