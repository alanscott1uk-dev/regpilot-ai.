# Outlook task and recovery checks

28 December 2026 · starting revision bbb4280 · fictional data only

## Local results

| Exercise | Observed result |
| --- | --- |
| Build | Full local Next.js production build completed with 90 static pages. TypeScript passed. Existing CSS compatibility warnings remain. |
| Application checks | 790 passed in npm test, 20 Python checks passed. The separate database access checks passed 3 of 3. |
| Full integration command | 260 passed, 0 failed, 7 skipped. Optional live publisher, OPC UA, MQTT, infrastructure policy and three database bridge fixture runs were not configured. |
| Packaged app | Smoke checks passed on 47 pages. Search, policy, PDF and Word extraction checks ran against the packaged routes. |
| Browsers | Chromium completed a declined sign-in, retry, two-task selection, edit, assignment, start, PDF upload, second account review, completion and repeat import at 1360, 1024, 768, 390 and 320 CSS pixels. The viewer could not access batch creation. A separate workspace without a connection could still open a manual task. |
| Accessibility | No violations reported for the selected axe WCAG 2.0 and 2.1 A and AA checks on the selection and confirmation sections at these widths. Assistive technology testing remains open. |
| Lost replies | At 390 pixels, the test dropped the response after a successful save. Both records were reused on retry. At 320 pixels, a selected file survived a review change until the test explicitly loaded the new state. |
| Database interruption | The forced audit error left zero imported tasks. Retry created all 25. The overlapping single and batch requests produced exactly 25 distinct creation records, including the existing task. |
| Recovery | An isolated PostgreSQL 17.11 cold restore retained the completed task, six task audit events, independent review, two files and weekly report. A second workspace could not download the evidence. The altered file was refused. Retrying the import preserved the original completion. |

## Reproduce the checks

Use Node 24, the locked packages, a fresh disposable local PostgreSQL 17 instance and Playwright Chromium. Set DATABASE_URL to its loopback URL with database name regpilot or postgres. Use a clean environment without production provider settings. The test creates and removes synthetic users and organisations. An integration test creates a temporary trigger scoped to one random test organisation and drops it afterwards. Never run these tests against customer data.

```sh
npm ci --no-audit --no-fund
npm run db:generate
bash scripts/init-ci-database.sh
npx prisma db execute --file security/test-role-setup.sql --schema prisma/schema.prisma
npx prisma db execute --file security/supabase-private-tables.sql --schema prisma/schema.prisma
npm test
npm run test:integration
node --import tsx --test --test-concurrency=1 tests/private-tables.integration.test.ts tests/outlook-tasks.integration.test.ts tests/work-hub.integration.test.ts
npm run test:recovery
REGPILOT_DISPOSABLE_TEST=true node --import tsx scripts/benchmark-outlook-tasks.ts
```

The recovery command uses the local PostgreSQL server binaries. Set REGPILOT_TEST_PG_BIN to their directory if pg_config is unavailable. The browser test uses three loopback ports and requires its own test build. Install Playwright Chromium or set CHROMIUM_PATH to a compatible executable.

```sh
export NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:55321
export NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=local-test-only
npm run build
REGPILOT_DISPOSABLE_TEST=true node --import tsx scripts/outlook-desk-journey.mjs
```

Never deploy this test build. The public test URL and key are compiled into it. Rebuild under the pilot configuration.

## What the checks measure

The local browser uses the actual Desk, Next.js routes, database and server permission checks. It simulates sign-in, Graph, object storage and scanner replies. The two browser accounts represent an editor and a separate administrator. No Microsoft tenant, live mailbox, external recipient or paying customer participates.

The database race uses two overlapping 25-item batches, a single-message import and one previously completed task. It checks the saved records and audit events. Injecting an audit failure must leave no partial imports. The restore test stops PostgreSQL, copies generated data and the associated evidence files and starts a separate restored copy. It checks the outcome, approval, history, weekly report, duplicate import, altered file rejection and cross-organisation isolation.

## Time to save 25 tasks

Twenty paired runs followed one warm-up pair. Each run used new synthetic message identifiers, the same editor, the same workspace and equivalent titles, dates and notes. The test alternated which method ran first. It timed service calls on local PostgreSQL 17.11 while other tests ran on the host. It excluded sign-in, mailbox reads, browser use and network requests to RegPilot. The original method awaited 25 individual calls. The new method saved the same number of tasks in one transaction.

| Method | Median | 95th percentile |
| --- | ---: | ---: |
| Single saves | 225.92 ms | 303.70 ms |
| Batch save | 18.27 ms | 24.09 ms |

Batch saving took less time in all 20 pairs. All 1,050 saved tasks including warm-up had distinct creation records. The test also checked the title, date and assignee of each task. These are local measurements. They do not measure employee productivity, customer latency or competing products.

<details>
<summary>All paired timings in milliseconds</summary>

| Pair | First method | Single saves | Batch save |
| ---: | --- | ---: | ---: |
| 1 | Batch | 279.88 | 20.48 |
| 2 | Single | 243.61 | 23.76 |
| 3 | Batch | 468.00 | 17.28 |
| 4 | Single | 217.48 | 21.14 |
| 5 | Batch | 271.73 | 18.06 |
| 6 | Single | 244.70 | 18.48 |
| 7 | Batch | 235.65 | 26.96 |
| 8 | Single | 276.76 | 11.80 |
| 9 | Batch | 303.70 | 13.86 |
| 10 | Single | 233.49 | 21.76 |
| 11 | Batch | 254.53 | 24.09 |
| 12 | Single | 209.42 | 19.02 |
| 13 | Batch | 187.95 | 22.37 |
| 14 | Single | 196.44 | 16.45 |
| 15 | Batch | 218.35 | 13.32 |
| 16 | Single | 170.39 | 12.18 |
| 17 | Batch | 134.49 | 12.98 |
| 18 | Single | 144.83 | 11.10 |
| 19 | Batch | 133.37 | 16.88 |
| 20 | Single | 198.56 | 21.49 |

</details>

## Before a customer pilot

Use a protected deployment with a dedicated test tenant. Recheck delegated access, refusal and revocation, Outlook flag and date behaviour, tenant switching, storage and antivirus responses, and restore a matched backup of the pilot database and file storage. For comparative claims, observe unaided first attempts on the same tasks and record errors, requests for help and elapsed time for both products.
