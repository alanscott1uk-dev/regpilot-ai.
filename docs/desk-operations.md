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

Test pop-up sign-in, cancellation, denied consent, tenant isolation and duplicate task creation. The picker reads at most 25 entries per request from the inbox, next 14 days of calendar events or library root. Inspect the proposed task and original link before saving. The link opens in the browser. Check that workspace members may see the title and any notes you choose to share. Teams opens a draft for the user to send. Calendar export creates an ICS file. There is no background inbox sweep, Microsoft write permission or two-way sync.

### Turning flagged email into work

1. From **My day**, choose **From Outlook** and **Flagged emails → tasks**. Sign in to the right work account. If the organisation has no connection, use **Enter a task by hand**.
2. Select the emails to share. Edit titles to remove private details. Check each internal target date against the original. A date supplied by Outlook uses the calendar day returned by Graph and may differ from a date shown in another time zone. The quick choices fill only blank dates and use the workspace UTC day.
3. Choose one assignee for these tasks. Review the titles, dates, workspace and assignee, then save. Use separate selections for different owners. A retained task keeps its current status, title, owner and date.
4. Open a task from the result list, attach your evidence and have a different eligible administrator check the original. While you wait, an open, visible task checks for updates every 30 seconds and on return to the tab. If you have unsaved inputs or an open document, review the update prompt before reloading. Completion still requires a separate decision.

This is an on-demand read of the first page of active flags in the Inbox, up to 25 messages. Older flags and other folders may be missing. A user can always check Outlook itself. Import leaves the flags alone. No mailbox token is saved for later polling. The browser sends the selected titles, target dates, assignee, workspace and a fingerprint per message. A fingerprint prevents repeat imports and does not attest to the contents of an email. Completion requires separately checked evidence.

### Local verification

See [the Outlook test notes](outlook-desk-verification.md) for the disposable fixtures and limits.

## Controls and documents

Enable approved collectors through the existing connector configuration and scheduler. Check successful, failed, missing and overdue evidence separately. The visible monitoring panel refreshes its display every minute. It does not run the scheduler. Verify a fresh reading as an administrator, inspect linked evidence on a task, and confirm that an outdated document version cannot be approved. Keep reviewer sign-off for applicability decisions.

## Accuracy and comparative trials

Run `node --import tsx scripts/evaluate-regulatory-drafts.ts fixtures/desk-draft-review.json` to check the synthetic examples. A mismatch exits with status 1. Invalid data exits with status 2. Use a separate, independently labelled held-out JSON set with the same schema for validation. Record the release, prompt and model, sectors, exclusions, false acceptances and false rejections. The evaluator checks stored proposals against their sources. It does not measure how often the model missed an obligation. Have a second reviewer label omissions and applicability separately. Cross-publication matches highlight potential differences for review.

Pre-register a comparator, edition, method and task sequence. Use consenting external participants in a protected pilot. Counterbalance the order of tools. Use equivalent inputs and record every attempt, independent review evidence, elapsed time, errors, corrections and assistance. The report keeps each participant's first attempt for the matched protocol, including failures. It withholds medians for incomplete or mixed-method cohorts and requires at least three qualifying participants. This is a display threshold. A superiority claim requires an adequately powered independent study with separate accuracy measures. Fewer edits alone cannot establish accuracy.

## My day

Desk opens on My day. The three queue totals can overlap. Confirm an alert against the original before choosing an owner and a target date. The list shows at most eight open priority matches. A safety notice needs an activity match, an earlier decision or a watchlist match to enter this view. Previous decisions come from the most recent 500 relevant events. Use All publications to check coverage outside this shortlist.

Official source checks have a separate clock. The text probe matches the ordered catalogue, canonical links, refresh modes, release and run ID. A discovery refresh cannot reset that clock. An older feed without a matching record shows unknown coverage. Manual entries stay visible. A current retrieval means the text was obtained, and a reviewer still needs to check applicability. An access denial calls for a permitted manual review. A source recovery leaves open investigations intact.

Choose up to twelve source checks for a single owner. The server checks current membership and reads the source statuses again. Any changed automatic check rejects the entire selection. Duplicate submissions reuse existing open work. A completed manual check may be scheduled again with a different target date. A completed automatic check can be reassigned on a subsequent failed observation. Each new task includes the official link and an audit entry.

## Publisher rollout

The scheduled collector uses `--legacy-12` while the deployed reader requires exactly twelve metadata publishers. This is separate from the official page catalogue. Run both scripts in a clean directory with a matching run ID and verified code revision. Use `python scripts/publish-horizon.py --validate-only` for local checks. No write credential is needed to validate. Check the result against the current production parser as well as the proposed reader.

When every active reader and rollback candidate can read mixed-generation history and all 21 feeds, test a separate full run and remove the legacy switch for rollout. The publisher refuses to replace a broader feed with a narrower one. After expansion roll back only to a compatible reader. The text watchdog pins the independently reviewed catalogue digest and manual positions. Update these together when a publication identity or review mode changes. A missing, partial or expired text result fails that watchdog even if publication discovery succeeded. Check the two statuses separately when investigating.

For a supervised independent host, the refresh endpoint and watcher expose discovery and text status separately. A limited discovery response can be returned by the endpoint. The standalone watcher only reports success for current discovery and current automatic texts. This fallback recovers discovery, while the scheduled official page reader remains responsible for text retrieval. Reconfirm successful checks from the actual runtime after activation before promising coverage.

## Measured outcomes

The daily report compares each participant’s time to their own comparison run. It shows the median of those ratios and the count who took at most half as long with no extra corrections. Each person contributes one first attempt per protocol. Incomplete, inconsistent or assisted comparisons do not establish the speed target.

Use `node --import tsx scripts/evaluate-extraction.ts path/to/labelled.json` on private, independently reviewed examples. The array contains one object per excerpt with the same input and output fields as the draft examples. Replace expected with reference, an array of objects containing quote, kind, conditions, exceptions and dateQuotes. Each quotation must occur exactly once. Include negative excerpts with empty reference lists and keep empty predictions. Labels may exceed the model output limit. The report separates raw from shown results and counts unmatched predictions and missed references. A wrong kind or missing exception counts as both a miss and an unmatched prediction. Exit 1 indicates a displayed precision or recall below 99%, an undefined measure or a saturated candidate list. Exit 2 means invalid data. The point targets do not certify legal accuracy. Independently assess action wording, completeness, territory, applicability and confidence intervals before making performance claims.

The public probe distinguishes API detail changes from text differences. CAPTURE_CHANGED includes a switch between HTML and API representations or an older baseline without capture metadata. DETAILS_CHANGED means the API details fingerprint changed while the bounded text stayed identical. Inspect both before deciding whether any substantive requirement changed. Neither is a legal conclusion.
