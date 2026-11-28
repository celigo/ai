import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { failureBody, ISSUE_TITLE, issueCommands, summarizeSyncLog } from "./sync-status-issue.mjs";

const EXP = "skills/exp/references/schemas";
const SPEC = "specs/v1/export/components/schemas";
const LOG = [
	`QUARANTINED ${EXP}/held.yml — not synced: upstream fix pending`,
	`ERROR ${EXP}/base.yml: source ${SPEC}/base.yml fails lint: issue-tracker key outside quotes`,
	`ERROR ${EXP}/a.yml: $ref target ${SPEC}/a.yml (from ${SPEC}/base.yml) fails lint: issue-tracker key outside quotes`,
	`ERROR ${EXP}/b.yml: $ref target ${SPEC}/b.yml (from ${SPEC}/base.yml) fails lint: mentions x-celigo-canon — the public bundles strip these validation-decision records`,
	`ERROR ${EXP}/preview.yml: source ${SPEC}/preview.yml missing at origin/main — re-point the map entry`,
	`ERROR ${EXP}/c.yml: $ref target ${SPEC}/c.yml (from ${SPEC}/base.yml) missing at origin/main`,
	`ERROR ${EXP}/base.yml: $ref ./cdc.yml#/Cdc — ${EXP}/cdc.yml is not present`,
	`ERROR ${EXP}/base.yml: $ref ./topic.yml#/Topic — ${EXP}/topic.yml is not present`,
	`ERROR ${EXP}/g.yml: source specs/v1/agentgroup/g.yml is in domain 'agentgroup', which has no dist bundle (internal?)`,
	`ERROR ${EXP}/x.yml: both ${SPEC}/x.yml and specs/v1/common/schemas/x.yml land here`,
	`UNMANAGED ${EXP}/stray.yml — add it to sync-map.json as synced (with a source) or editorial`,
	"",
].join("\n");

test("summarizeSyncLog groups only the ERROR lines by class, largest first", () => {
	assert.deepEqual(
		summarizeSyncLog(LOG).map(({ name, lines }) => [name, lines.length]),
		[
			["fails lint: issue-tracker key outside quotes", 2],
			["dangling $ref once synced", 2],
			["fails lint: mentions x-celigo-canon — the public bundles strip these validation-decision records", 1],
			["mapped source missing upstream — re-point sync-map.json", 1],
			["$ref target missing upstream", 1],
			["source in a domain with no dist bundle", 1],
			["other", 1],
		],
	);
	assert.equal(summarizeSyncLog(LOG)[0].lines[0], `${EXP}/base.yml: source ${SPEC}/base.yml fails lint: issue-tracker key outside quotes`);
	assert.deepEqual(summarizeSyncLog("Updated 3 file(s)\n"), []);
});

test("failureBody names the run, the IAS SHA and the count, and copies only ERROR lines", () => {
	const body = failureBody({ runUrl: "https://example.test/run/1", iasSha: "c754af6", log: LOG });
	assert.match(body, /^The scheduled schema sync failed\.\n\n- Run: https:\/\/example\.test\/run\/1\n- integrator-api-specs: `c754af6`\n- ERROR lines: 9\n/);
	assert.match(body, /### fails lint: issue-tracker key outside quotes \(2\)\n\n```\n/);
	assert.doesNotMatch(body, /QUARANTINED|UNMANAGED|^ERROR /m);
});

test("failureBody caps each class and says when the job failed outside the sync step", () => {
	const many = Array.from({ length: 30 }, (_, i) => `ERROR ${EXP}/base.yml: $ref ./f${i}.yml#/F — ${EXP}/f${i}.yml is not present`).join("\n");
	const body = failureBody({ runUrl: "u", iasSha: "s", log: many });
	assert.match(body, /### dangling \$ref once synced \(30\)/);
	assert.match(body, /… and 5 more in the run log\./);
	assert.doesNotMatch(body, /f25\.yml/);
	assert.match(failureBody({ runUrl: "u", iasSha: "unknown", log: "" }), /logged no ERROR lines, so the job failed at another step/);
});

test("issueCommands opens the issue, comments while it is open, and closes it on success", () => {
	const run = { runUrl: "https://example.test/run/2", iasSha: "abc1234", log: LOG };
	const body = failureBody(run);
	assert.deepEqual(issueCommands({ ...run, status: "failure", openIssue: null }), [
		["issue", "create", "--title", ISSUE_TITLE, "--body", body],
	]);
	assert.deepEqual(issueCommands({ ...run, status: "failure", openIssue: 230 }), [["issue", "comment", "230", "--body", body]]);
	assert.deepEqual(issueCommands({ ...run, status: "success", openIssue: 230 }), [
		["issue", "close", "230", "--comment", "The schema sync passed again: https://example.test/run/2"],
	]);
	assert.deepEqual(issueCommands({ ...run, status: "success", openIssue: null }), []);
});

const cli = fileURLToPath(new URL("sync-status-issue.mjs", import.meta.url));

test("the CLI prints the gh commands in a dry run, and exits 2 on bad arguments", () => {
	const run = spawnSync(process.execPath, [cli, "success", "--run-url", "u", "--dry-run", "--open-issue", "7"], { encoding: "utf8" });
	assert.equal(run.status, 0);
	assert.match(run.stdout, /^DRY RUN: gh "issue" "close" "7" "--comment" <text below>\n----- text -----\nThe schema sync passed again: u\n/);
	assert.equal(spawnSync(process.execPath, [cli, "failure"]).status, 2);
});
