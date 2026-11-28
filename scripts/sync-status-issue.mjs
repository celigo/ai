#!/usr/bin/env node
/**
 * Keep one GitHub issue open while the scheduled schema sync (.github/workflows/sync-schemas.yml)
 * is failing, so a failed run is noticed the same day: a failed run opens the issue, or comments on
 * it if it is already open; the next successful run closes it with a comment linking the run.
 *
 * The body is built from the sync's own ERROR lines, grouped by class with counts. Those lines are
 * paths, SHAs and reasons only (scripts/sync-schemas.mjs is written to that rule); nothing else from
 * the log is copied, because this repo and its issues are public.
 *
 * Usage: node scripts/sync-status-issue.mjs failure --run-url <url> --ias-sha <sha> [--log <file>]
 *        node scripts/sync-status-issue.mjs success --run-url <url>
 *        add --dry-run [--open-issue <number>] to print the gh commands instead of running them
 *        (--open-issue stands in for the open issue gh would find).
 * Calls `gh` with GH_TOKEN; the workflow's GITHUB_TOKEN needs `issues: write`.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const ISSUE_TITLE = "Schema sync is failing";
const MAX_LINES_PER_CLASS = 25;

/** Error classes in the order they are tested; a lint failure is classed by its signature. */
const CLASSES = [
	{ test: (line) => line.match(/ fails lint: (.+)$/)?.[1], name: (reason) => `fails lint: ${reason}` },
	{ test: (line) => / source \S+ missing at /.test(line), name: () => "mapped source missing upstream — re-point sync-map.json" },
	{ test: (line) => / \$ref target \S+ .*missing at /.test(line), name: () => "$ref target missing upstream" },
	{ test: (line) => / is not present$/.test(line), name: () => "dangling $ref once synced" },
	{ test: (line) => / which has no dist bundle /.test(line), name: () => "source in a domain with no dist bundle" },
	{ test: (line) => / YAML the stripper can't outline /.test(line), name: () => "YAML the stripper can't outline" },
];

/** The sync log's ERROR lines grouped by class, largest first: `[{ name, lines }]`. */
export function summarizeSyncLog(log) {
	const groups = new Map();
	for (const raw of log.split("\n")) {
		if (!raw.startsWith("ERROR ")) continue;
		const line = raw.slice("ERROR ".length);
		const match = CLASSES.map((c) => ({ c, hit: c.test(line) })).find(({ hit }) => hit);
		const name = match ? match.c.name(match.hit) : "other";
		groups.set(name, [...(groups.get(name) ?? []), line]);
	}
	return [...groups].map(([name, lines]) => ({ name, lines })).sort((a, b) => b.lines.length - a.lines.length);
}

/** The issue body (or comment) for a failed run. */
export function failureBody({ runUrl, iasSha, log }) {
	const classes = summarizeSyncLog(log);
	const total = classes.reduce((n, c) => n + c.lines.length, 0);
	const out = [
		"The scheduled schema sync failed.",
		"",
		`- Run: ${runUrl}`,
		`- integrator-api-specs: \`${iasSha}\``,
		`- ERROR lines: ${total}`,
		"",
	];
	if (total === 0) {
		out.push("The sync step logged no ERROR lines, so the job failed at another step. See the run.", "");
	}
	for (const { name, lines } of classes) {
		const shown = lines.slice(0, MAX_LINES_PER_CLASS);
		out.push(`### ${name} (${lines.length})`, "", "```", ...shown, "```");
		if (lines.length > shown.length) out.push(`… and ${lines.length - shown.length} more in the run log.`);
		out.push("");
	}
	out.push(
		"Each guard is described in `scripts/sync-schemas.mjs`. Fix the source in integrator-api-specs, or the map here.",
		"This issue closes on the next successful sync.",
	);
	return out.join("\n");
}

/**
 * The gh commands (argument arrays) that bring the issue in line with a run.
 * `openIssue` is the number of the open sync issue, or null.
 */
export function issueCommands({ status, openIssue, runUrl, iasSha, log = "" }) {
	if (status === "success") {
		if (openIssue === null) return [];
		return [["issue", "close", String(openIssue), "--comment", `The schema sync passed again: ${runUrl}`]];
	}
	const body = failureBody({ runUrl, iasSha, log });
	if (openIssue === null) return [["issue", "create", "--title", ISSUE_TITLE, "--body", body]];
	return [["issue", "comment", String(openIssue), "--body", body]];
}

const gh = (args) => execFileSync("gh", args, { encoding: "utf8" });

function findOpenIssue() {
	const open = JSON.parse(
		gh(["issue", "list", "--state", "open", "--author", "app/github-actions", "--limit", "100", "--json", "number,title"]),
	);
	return open.find((i) => i.title === ISSUE_TITLE)?.number ?? null;
}

function main() {
	const args = process.argv.slice(2);
	const opt = (name, fallback) => {
		const i = args.indexOf(name);
		return i === -1 ? fallback : args[i + 1];
	};
	const status = args[0];
	const runUrl = opt("--run-url");
	const iasSha = opt("--ias-sha", "unknown");
	const logFile = opt("--log");
	const dryRun = args.includes("--dry-run");
	if (!["failure", "success"].includes(status) || !runUrl) {
		console.error("Usage: sync-status-issue.mjs failure|success --run-url <url> [--ias-sha <sha>] [--log <file>] [--dry-run]");
		process.exit(2);
	}

	const log = logFile && existsSync(logFile) ? readFileSync(logFile, "utf8") : "";
	const openArg = opt("--open-issue");
	const openIssue = dryRun ? (openArg ? Number(openArg) : null) : findOpenIssue();
	const commands = issueCommands({ status, openIssue, runUrl, iasSha, log });
	if (commands.length === 0) console.log("No open sync-failure issue — nothing to do.");
	for (const command of commands) {
		if (dryRun) printDryRun(command);
		else console.log(gh(command).trim());
	}
}

/** Print a gh command with its body or comment text written out below it. */
function printDryRun(command) {
	const textAt = command.findIndex((a) => a === "--body" || a === "--comment") + 1;
	const shown = command.map((a, i) => (i === textAt && textAt > 0 ? "<text below>" : JSON.stringify(a)));
	console.log(`DRY RUN: gh ${shown.join(" ")}`);
	if (textAt > 0) console.log(`----- text -----\n${command[textAt]}\n----------------`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
