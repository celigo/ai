# Troubleshooting Flows with the `celigo` CLI

The commands for each step of the troubleshooting-flows Diagnostic Workflow. Step numbers match [SKILL.md](../SKILL.md). Before the first write of a session (retry, resolve, run, cancel), confirm which account the CLI targets with one `celigo profile whoami` (the account, environment and token it authenticates as) -- see getting-started, "Which account the CLI targets".

## Symptom --> First Command

| Symptom | Run first | Then |
|---|---|---|
| Flow totally failed | `celigo jobs list --type flow --flow <flowId> --limit 1` | Check `numPagesGenerated` -- if 0, export failed; check connection and query |
| Partial errors | `celigo flows error-summary <flowId>` | `celigo flows error-analysis <flowId> <stepId>` to find root cause pattern; for a Tool step's row, `celigo flows error-summary <flowId> --tool-import-id <toolStepId>` first (step 2) |
| Empty run (0 records) | `celigo jobs list --type flow --flow <flowId> --limit 1` | Check export config (`resourcePath`, delta state, output filter), and `celigo flows audit <flowId>` for an export whose `_connectionId` changed |
| Some records never arrived, and no errors | `celigo jobs get <jobId>` (each step's `numIgnore`) | `celigo --jq '.logs[] \| select(.status == "ignore")' flows execution-logs <flowId> <jobId>` lists each skipped record and the step (`_expOrImpId`) that skipped it |
| Stuck / long-running | `celigo jobs current --flow <flowId>` | Check job status; if `retrying`, inspect rate limiting or connection issues |
| Nobody was told about a failed or slow run | `celigo notifications list` and `celigo alerts list --flow <flowId>` | Alerts and Notifications below |
| Scheduled runs not appearing | `celigo flows get <flowId>` and `celigo jobs current --flow <flowId>` | Work through Missed Scheduled Runs below; never rewrite a working schedule as the fix |
| Intermittent failures | `celigo jobs list --type flow --flow <flowId> --status failed` | Compare with the `--status completed` runs; check token expiry and rate limits |
| A flow that used to work started failing | `celigo flows audit <flowId>` | Its entries include the flow's exports, imports, their connections and the scripts they use; look for changes just before the first error |
| Errors that "went away" | `celigo flows resolved-errors <flowId> <stepId>` | Check each error's `resolvedBy`, and the retry jobs (`celigo jobs list --type retry --flow <flowId>`); zero open errors is not proof of recovery |
| "It created duplicates" | `celigo jobs list --type flow --flow <flowId> --created-gte <iso> --created-lte <iso>` | Follow building-flows' Duplicate Records, whose cli.md has the rest |
| A Data Ingestion sync failed | `celigo sync-jobs list --sync <syncId>` | `celigo sync-jobs errors <syncJobId>` for its errors; once the cause is fixed, `celigo syncs run <syncId>` runs it again (a write) |
| **Silent logic bug** (no errors, wrong output) | `celigo flows test-run <flowId> --export <genId>` | If test-run can't reach it, enable execution logging (step 6) and run for real |
| **Production incident** (real traffic matters) | `celigo flows enable-execution-logs <flowId>` then run | Read per-record I/O with `query-execution-logs` / `execution-log-detail`; the failing stage names the problem |

## 1. Check the run status

```bash
celigo jobs list --type flow --flow <flowId> --limit 1   # Most recent job
celigo jobs get <jobId>                                  # The run with its per-step child jobs
celigo jobs current --flow <flowId>                      # Currently running job
```

## 2. Get the per-step error counts

```bash
celigo flows error-summary <flowId>                  # Per-step error counts
celigo flows error-summary <flowId> --tool-import-id <toolStepId>   # A Tool step's chain, step by step
```

A Tool step's row counts the open errors of its whole tool chain, but each error is listed under the step inside the tool that failed. Pass `--tool-import-id` with the Tool step's id (from CLI 2026.12.1) for the chain's per-step counts -- every export and import of the tool and of the tools it nests -- then read the failing step's errors with `celigo flows errors <flowId> <stepId>` (step 4). Each Tool level of the chain has two more rows, `toolStage` `input` and `output`, for the errors at the tool's two ends. A Tool step nested inside another tool answers no rows: pass the flow's own Tool step.

## 3. Analyze error patterns

```bash
celigo flows error-analysis <flowId> <exportOrImportId> [--limit 200]
```

`error-analysis` only samples up to `--limit` errors (default 100). For flows with thousands of errors, raise the limit to get an accurate pattern distribution.

## 4. Inspect individual errors

```bash
celigo flows errors <flowId> <exportOrImportId>                       # list open errors (note the errorId of each)
celigo flows error <flowId> <exportOrImportId> <errorId> --retry-data       # inspect one error + its editable retry data
celigo flows error <flowId> <exportOrImportId> <errorId> --request-detail   # + the captured HTTP request/response
```

`flows error` takes the `errorId` (the `_id` from `flows errors`), not a `reqAndResKey` or `retryDataKey` -- it resolves those internal keys for you: `--request-detail` follows the error's `reqAndResKey`, `--retry-data` follows its `retryDataKey`. Use `debug-request-detail` only when you already hold a raw `reqAndResKey` from `debug-requests`.

**Integration App steps** (the export or import carries `_connectorId`; SKILL.md, Which Step Failed?):

```bash
celigo imports audit <importId>                  # the step's changes: source "connector" is the app, "system" the platform
celigo exports audit <exportId>
celigo integrations settings <integrationId>     # the app's settings fields and their current values
```

Saving a setting is `celigo integrations persist-settings`, a write -- see using-marketplace-templates.

## 5. Test run

```bash
celigo flows test-run <flowId> --export <exportId>
celigo flows test-run-step-results <flowId> <runId> <stepId>
celigo flows test-run-step-logs <flowId> <runId> <exportOrImportId>
```

The flow may be enabled or disabled -- an enabled flow's test run answers 200 and runs (live-verified 2026-10-14; CLI 2026.9.x's help still says it must be disabled). Don't disable a live flow to test it.

`test-run` returns `{metadata, flowJob, childJobs}` -- metadata lists stage names per bubble. Follow with `test-run-step-results` to get `stages[] = [{name, input, output, errors}]` per bubble. Errors include `retryData` inline. Test runs write no script-log entries, so read a hook's effect here; `celigo scripts debug-logs <scriptId>` only has entries from real runs.

The operations in SKILL.md's "what each way of running something touches" table: a test run is `celigo flows test-run` (or `celigo tools test-run`, `celigo apis test-run`); invoking an export on its own is `celigo exports invoke <exportId>`, which reads live (and consumes the file on a Celigo Storage file export with `file.skipDelete: false`) -- without the id, `celigo exports invoke` previews a piped document; invoking an import on its own is `celigo imports invoke`, which writes; a real run is `celigo flows run`; retrying is `celigo flows retry-errors`. A previewed document that carries a `mockOutput` other than `null` or `""` (a GET of the export returns any saved one) makes no read, except on an HTTP export in file mode with `file.output` `metadata` or omitted, where what a preview does with a `mockOutput` is not documented. Outside that undocumented case, a non-empty `mockOutput` object comes back as a lone `parse` stage. In a preview without `--integration` of an HTTP export not in file mode, that stage holds one record at most, from the mock's first item, and the transform, output filter and `preSavePage` hook are not run on it; in that preview of a file-mode HTTP export with `file.type` `csv`, `file.output` `records` and no `sampleData`, it also holds one record at most, from the mock's first item (and on an FTP export with those settings, the first record for a two-record mock). The preview of a piped document reads no source either when, on an FTP export or an HTTP export in file mode with `file.type` `csv` and `file.output` `records`, `metadata` or omitted, it carries non-empty text in `sampleData`. Without a `mockOutput` that text is parsed with the document's `file` settings: with `records` or the output omitted its records go on to the stages after the parse, with `metadata` any `parse` stage has null `data` and is followed by no transform or output filter stage, though a preSavePage hook's stage does, and text with no data rows has no `parse` stage. These are not the only cases with no read. Send neither `mockOutput` nor `sampleData` to preview the records the source returns.

## 6. Execution logs

```bash
# 1. Arm debug logging on the flow (optionally bound the window; default and maximum 60 minutes)
celigo flows enable-execution-logs <flowId> [--duration <minutes>]
# A window longer than an hour, to catch a nightly run: set its end directly, up to the plan's
# maxDebugDuration (72 hours on a plan that allows 4320 minutes; a later end is refused with 422)
celigo flows set <flowId> logging.debugUntil=<ISO time>

# 2. Trigger the run (or wait for the next scheduled run)
celigo flows run <flowId> -y

# 3. After the run, list the captured per-record logs for the job
celigo flows execution-logs <flowId> <jobId>

# 4. Drill into one record's steps, then one stage's data (stage names: SKILL.md step 7)
celigo flows query-execution-logs <flowId> <jobId> --export-or-import-id <id> --group-id <gid> --record-id <rid>
celigo flows execution-log-detail  <flowId> <jobId> --export-or-import-id <id> --stage <stage> --group-id <gid> --record-id <rid>

# 5. Disarm debug logging
celigo flows disable-execution-logs <flowId>
```

Execution logging auto-disables after `--duration` minutes; the CLI silently clamps a larger value to 60, and the platform enforces the plan's own `maxDebugDuration`. If the flow runs after the window expires, you get no logs. `celigo jobs get <jobId>` shows the `logMode` a past run ran under. The plan's limits (`enabled`, `maxLogMode`, `maxDebugDuration` in minutes, `maxRetentionPeriod` in days) are on the license: `celigo --jq '.[] | select(.logging) | {type, logging}' subscriptions licenses`.

`execution-logs` and `query-execution-logs` don't list a record's stages, so ask `execution-log-detail --stage` for each one by name (SKILL.md step 7). `execution-logs` prints one page of the run's index, as `{logs, nextPageUrl}`; a run logged at `basic` has one too. Each `execution-log-detail` entry names its stage; an unknown stage returns the same empty result as one that captured nothing, with no error. An `errors` entry's `errorId` is that error's `errorId` in `flows errors` (for a Tool step, the step inside the tool that failed); the entry is not updated when the error is resolved or deleted, so `flows errors` and `flows resolved-errors` say where it is now.

## 7. Low-level debug primitives

```bash
# Flow-level execution logging
celigo flows enable-execution-logs <flowId> [--duration <minutes>]
celigo flows disable-execution-logs <flowId>
celigo flows execution-logs <flowId> <jobId>
celigo flows query-execution-logs <flowId> <jobId> --export-or-import-id <id> --group-id <gid> --record-id <rid>
celigo flows execution-log-detail <flowId> <jobId> --export-or-import-id <id> --stage <stage> --group-id <gid> --record-id <rid>

# Per-bubble HTTP request/response (arm the step first with exports/imports enable-debug)
celigo flows debug-requests <flowId> <exportOrImportId> [--since 60]
celigo flows debug-request-detail <flowId> <exportOrImportId> <key>

# Per-resource debug windows (at most 60 minutes; none is retroactive)
celigo exports enable-debug <id>          # the step's requests: read them with flows debug-requests above
celigo imports enable-debug <id>
celigo scripts enable-debug <id>          # adds console.debug lines to celigo scripts debug-logs <id>
celigo connections enable-debug <id>      # every flow's traffic on it: celigo connections debug-logs <id>
```

## 8. Fix and retry (or resolve)

**Fix the configuration** with `celigo <type> set` (which does the GET, edit, and PUT for you; on a connection it takes only the whitelisted fields -- see configuring-connections), then prove the fix on one record before retrying the rest:

```bash
celigo flows retry-errors <flowId> <exportOrImportId> <retryDataKey>   # prints the retry job's ID
celigo jobs get <retryJobId>                                           # numSuccess 1, numError 0? then:
celigo flows retry-errors <flowId> <exportOrImportId> -y               # retry the rest
```

`retry-errors` takes comma-separated `retryDataKey`s from `flows errors`, not `errorId`s.

**Fix the data** when specific records have bad values:

```bash
celigo --jq '.retryData' flows error <flowId> <exportOrImportId> <errorId> --retry-data > data.json
# Edit data.json (the retryData object), then push it back by errorId:
celigo flows update-error-data <flowId> <exportOrImportId> <errorId> < data.json
celigo flows retry-errors <flowId> <exportOrImportId> <retryDataKey>
```

**Resolve without retry** when errors are expected or not worth reprocessing:

```bash
celigo flows resolve-errors <flowId> <exportOrImportId> errorId1,errorId2
celigo flows resolve-errors <flowId> <exportOrImportId> -y
```

## 9. Verify the fix

```bash
celigo flows run <flowId> -y
celigo jobs list --type flow --flow <flowId> --limit 1
celigo flows error-summary <flowId>
celigo jobs get <retryJobId>                 # after a retry: the retry job's counts
```

## Monitoring Lenses

- **Running:** `celigo jobs current --flow <flowId>`
- **Completed:** run history is `celigo jobs list --type flow --flow <flowId>` (narrow it with `--status` and `--created-gte` / `--created-lte`); runtime history is `celigo flows run-stats <flowId>` (average, p5 and p95 per bucket, over 1 hour to 90 days). `celigo jobs run-stats --flow <flowId>` only totals the runs that finished in the last 24 hours, and a flow with none in that window has no row.
- **Open vs resolved errors:** `celigo flows errors <flowId> <exportOrImportId>` (open) and `celigo flows resolved-errors <flowId> <exportOrImportId>` (resolved, with `resolvedBy`)

### Alerts and Notifications

```bash
celigo flows run-stats <flowId> [--start-time <iso>] [--threshold <minutes>]   # runtime history and the suggested threshold
celigo alerts list --flow <flowId>              # or --integration <id>; --last-triggered never, --last-triggered-gte <iso>
celigo alerts get <alertId> --populate          # recipients as {_id, name, email}
echo '{"type":"long-runtime","_flowId":"<flowId>","longRuntime":{"thresholdMinutes":30},"_recipientEmails":["ops@example.com"]}' | celigo alerts create
celigo alerts set <alertId> longRuntime.thresholdMinutes=45   # keeps the recipient list
celigo alerts add-recipients ops@example.com --alerts <alertId>
celigo alerts delete <alertId> -y
celigo notifications list                       # every user's subscriptions
celigo notifications subscribe --user <email> --flow <flowId>     # or --integration, --connection, --sync
celigo notifications unsubscribe --user <email> --flow <flowId>
```

An integration-level alert sends `_integrationId` instead of `_flowId`. Every alert write needs full mode, since a new recipient can be invited. `alerts update` takes `{longRuntime, _recipientEmails}` and replaces both; `set` rebuilds the list from a populated read and changes only what you name. `remove-recipients` on an alert's last recipient exits 1 and prints the refusal under `failed`. `notifications subscribe` and `unsubscribe` report each item: `statusCode` 201 for a new subscription, 200 for one that already existed or was removed. `flows run-stats` answers `{emptyState: true}` when the window has fewer than 3 completed runs (widen it with `--start-time`), and `{clickhouseAvailable: false}` when the account has no run statistics.

### Event Reports

```bash
echo '{"type":"flow_events","_flowIds":["<flowId>"],"startTime":"<iso>","endTime":"<iso>"}' | celigo event-reports create   # endTime defaults to now
celigo --jq '{status, reportGenerationErrors}' event-reports get <reportId>   # repeat until completed, failed or canceled
celigo --jq '.signedURL' event-reports signed-url <reportId>                  # completed reports only; valid about 15 minutes
curl --compressed -o events.csv '<signedURL>'                                # the file is gzip-encoded
celigo event-reports list                                                     # every report in the account, none deletable
celigo event-reports cancel <reportId> -y                                     # queued or running reports only
```

The CLI has no command that downloads the file: fetch the link with `curl --compressed` if you can run it, or hand the link over. `create` answers 422 for a window over 3 days ("the time gap between start and end time can't exceed 3 days") or a start more than 30 days back ("can't go beyond 30 days"), and creates nothing. `cancel` on a completed report exits 1 with 422 "An event report status cannot be modified once its in completed status."

## Error Lifecycle and Retries

```bash
celigo --jq '.[] | {errorId, classification, retryAt, retryDataKey, traceKey}' flows errors <flowId> <exportOrImportId>
celigo jobs get <retryJobId>                     # status, numSuccess, numError
celigo jobs errors <retryJobId>                  # the records that failed again
celigo jobs list --type retry --flow <flowId>    # retry history, including the platform's own (triggeredBy: auto)
celigo flows resolved-errors <flowId> <exportOrImportId>   # resolvedBy "auto": a later success, a newer failure, or the platform closed it
celigo platform get 'v1/flows/<flowId>/jobs/search?traceKeyPrefix=<traceKey>&createdAt_gte=<iso>'   # the runs that carried one record
```

`celigo flows retry-errors` prints the ID of the retry job it queues. The trace-key search lists every run that carried the record, whatever happened to it there; pass its whole trace key (a very short prefix matches nothing), and narrow with `createdAt_gte` / `createdAt_lte`, since it returns at most 1000 runs and `platform get` sends one request.

`celigo flows tag-errors` replaces each listed error's tag set and takes at most 3 `tagIds` -- each tag's five-character `tagId` code from `celigo tags list`, not its `_id` (refused with 400 "Please provide valid tagIds for tags field."). `flows errors` shows an error's current tags by name, so map them to codes and merge before you write.

```bash
celigo tags list                                          # the account's tags: _id, tag (the name), tagId (the code)
echo '{"tag":"Vendor outage"}' | celigo tags create        # the platform generates the tagId; names are unique ignoring case (422)
celigo tags set <_id> tag="Vendor issue"                  # rename; the tagId never changes
celigo tags delete <_id> -y                               # permanent (no recycle bin); errors that carried the tag lose it
```

A step removed from its flow drops out of `celigo integrations errors <integrationId>` and `celigo flows error-summary <flowId>`; `celigo flows errors` and `celigo flows resolve-errors` on it, and `celigo jobs errors <jobId>` for a run that used it, answer 404 (CLI 2026.10.1's hint names the flow as if it were missing); re-attach the step to read or resolve its errors (SKILL.md gotcha 14).

## Stuck-Flow Triangulation

1. **Run state:** `celigo jobs current --flow <flowId>` and `celigo jobs list --type flow --flow <flowId> --limit 1`.
2. **Queue depth:** `celigo connections get <connectionId>` -- the document's `queues[].size`, and whether it is `offline`. With `autoRecoverRateLimitErrors` on, compare the adaptor block's `concurrencyLevel` with its `targetConcurrencyLevel` (for HTTP, `http.concurrencyLevel`): lower means the connection is recovering from rate limits.
3. **What else is active:** `celigo jobs current` across the account, matched to the flows that share the connection.

A run frozen for hours: `celigo jobs get <flowJobId>` inlines the per-step child jobs -- read their counts, not the parent's. Cancel the parent and re-run, only if no import wrote:

```bash
celigo jobs cancel <flowJobId> -y
celigo jobs get <flowJobId>          # repeat until status is canceled
celigo flows run <flowId> -y
```

Truly stuck: capture `celigo jobs diagnostics <jobId>` and escalate to Celigo support.

## Missed Scheduled Runs

```bash
celigo --jq '{disabled, schedule, timezone, sources: [.pageGenerators[]? | {_exportId, schedule}]}' flows get <flowId>   # no timezone: the account owner's profile time zone, or UTC when the owner has none
celigo jobs current --flow <flowId>                      # a run still queued or running
celigo jobs list --type flow --flow <flowId> --limit 5   # recent runs, times in UTC; triggeredBy "system" marks a scheduled one
celigo flows run <flowId> -y                             # catch up -- a write, so only once the user agrees
```

Don't `celigo flows set <flowId> schedule=...` to fix a miss.

## More Commands

```bash
# Job inspection
celigo jobs cancel <jobId> [-y]
celigo flows cancel-jobs <flowId> [-y]      # cancels every in-progress run of the flow at once
celigo jobs diagnostics <jobId>             # Diagnostic bundle -- include it when Celigo support asks for details
celigo jobs download-files <jobId>
celigo jobs get <jobId>
celigo jobs errors <jobId>
celigo jobs run-stats [--flow <flowId>] [--integration <integrationId>]   # totals of the runs that finished in the last 24 hours

# Connection health
celigo connections ping <connectionId>

# Error investigation
celigo flows resolved-errors <flowId> <exportOrImportId>

# Error resolution
celigo flows assign-errors <flowId> <exportOrImportId> <email> [errorIds] [-y]
celigo flows delete-resolved-errors <flowId> <exportOrImportId> [errorIds] [-y]
celigo flows tag-errors <flowId> <exportOrImportId>

# Flow state
celigo flows last-export-date <flowId>      # The delta checkpoint of the flow's first source (each source keeps its own)
celigo flows run <flowId> [--start-time <ISO8601>] [--end-time <ISO8601>] [--export-ids <ids>] [-y]   # Reprocess a window
```

`--start-time` and `--end-time` take a full calendar date (`YYYY-MM-DD`), read as midnight UTC, or a timestamp whose zone is `Z` or an offset, on a day the calendar has; a time that names no zone is refused before the run. `--end-time` becomes the checkpoint of each source the run covers, once the run completes, even a past one, so the next run re-reads everything after it (SKILL.md gotcha 6).

## Common Errors

```bash
celigo flows set <flowId> disabled=false             # 422 inactive_flow on flows retry-errors: re-enable, then retry
celigo jobs current --flow <flowId>                  # 409 job_already_queued on flows run: the run still in progress
celigo --jq '.mockOutput' exports get <exportId>     # a test run replaying old sample records: the export's saved mock
celigo exports set <exportId> mockOutput=null        # clear it so test runs read the live source
```
