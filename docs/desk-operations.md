# RegPilot Desk pilot and recovery

The new desk is at `/team/desk`. Release the branch into an isolated pilot first. Keep the existing collection schedule in place. The independent refresh and Microsoft intake require separate opt-in configuration.

## Horizon recovery

1. Apply `prisma/changes/horizon-reserve.sql` to the pilot PostgreSQL database. Keep the schema outside any published schema list. If the application uses a separate role, grant it schema USAGE and table SELECT and UPDATE only. Verify that public roles cannot read or write the table.
2. Set `REGPILOT_HORIZON_RESERVE=true` in the application and store a dedicated random ASCII bearer secret of 32–256 characters as `REGPILOT_HORIZON_REFRESH_SECRET`. Use a server environment with a 120-second request budget. Vercel preview environments disable the reserve.
3. On an independently supervised host, set the same secret and `REGPILOT_PUBLIC_ORIGIN` to the HTTPS root of the pilot. Keep secrets out of URLs, shell history and logs. Run `node scripts/horizon-watch.mjs --once`. Verify the response state and collection time. Run `node scripts/horizon-watch.mjs` under supervision to repeat five minutes after each check. Alert on a missing heartbeat, a non-success result, repeated limited coverage or a snapshot over three hours old.
4. The watcher calls `POST /api/internal/horizon-refresh`. A current report under 55 minutes old suppresses collection. Recovery has an 85-second fetch budget, one expiring database lease and a retry delay. A limited report can return a successful check. Inspect provider coverage separately. The watcher still depends on the application and database.
5. In the pilot, verify stale primary recovery and a failed refresh. Compare `/api/horizon/health` with the latest publisher timestamps and review the limitations. Roll back by stopping the watcher, disabling the flag and revoking the dedicated secret. Leave the original feed intact.

The reserve contains public discovery metadata. For evidence recovery, run `npm run test:recovery` with local PostgreSQL binaries available. This creates and restores synthetic data. Separately restore an authorised database backup and matching object versions into isolated storage, verify checksums, access boundaries and approval history, and record actual data loss and recovery duration before making availability commitments.

## Microsoft 365

Register a single-tenant Entra SPA with the exact redirect URI `https://<pilot-host>/microsoft-return.html`. Use delegated Graph permissions `Mail.ReadBasic`, `Calendars.ReadBasic` and, if required, `Files.Read`. Confirm the pilot account can access its configured drive. Set the server variable `REGPILOT_DESK_MICROSOFT` to JSON keyed by RegPilot organisation ID. Omit both drive and host to disable library intake. Never put a client secret in the registration.

```json
{"<organisation UUID>":{"tenant":"<tenant UUID>","client":"<SPA client UUID>","drive":"<drive ID>","host":"example.sharepoint.com"}}
```

Test pop-up sign-in, cancellation, denied consent, tenant isolation and duplicate task creation. The picker reads at most 25 entries per request from the inbox, next 14 days of calendar events or library root. Inspect the proposed task and original link before saving. Check that workspace members may see the selected title and link. Teams opens a draft for the user to send. Calendar export creates an ICS file. There is no background inbox sweep, Microsoft write permission or two-way sync.

## Controls and documents

Enable approved collectors through the existing connector configuration and scheduler. Check successful, failed, missing and overdue evidence separately. The visible monitoring panel refreshes its display every minute. It does not run the scheduler. Verify a fresh reading as an administrator, inspect linked evidence on a task, and confirm that an outdated document version cannot be approved. Keep reviewer sign-off for applicability decisions.

## Accuracy and comparative trials

Run `node --import tsx scripts/evaluate-regulatory-drafts.ts fixtures/desk-draft-review.json` to check the synthetic examples. A mismatch exits with status 1. Invalid data exits with status 2. Use a separate, independently labelled held-out JSON set with the same schema for validation. Record the release, prompt and model, sectors, exclusions, false acceptances and false rejections. The evaluator checks stored proposals against their sources. It does not measure how often the model missed an obligation. Have a second reviewer label omissions and applicability separately. Cross-publication matches highlight potential differences for review.

Pre-register a comparator, edition, method and task sequence. Use consenting external participants in a protected pilot. Counterbalance the order of tools. Use equivalent inputs and record every attempt, independent review evidence, elapsed time, errors, corrections and assistance. The report keeps each participant's first attempt for the matched protocol, including failures. It withholds medians for incomplete or mixed-method cohorts and requires at least three qualifying participants. This is a display threshold. A superiority claim requires an adequately powered independent study with separate accuracy measures. Fewer edits alone cannot establish accuracy.
