#!/usr/bin/env node
/**
 * Run only the skills sync's guards against an integrator-api-specs (IAS) ref — the check IAS pull
 * requests run, so text that would stop the sync fails there, before it merges.
 *
 * Plans the sync exactly as scripts/sync-schemas.mjs does (planSync, same map, same guards) and
 * writes nothing. Drift is not a failure: only guard errors are. Two kinds of error are reported as
 * warnings instead, because the fix for them lives in this repo and cannot merge before the IAS
 * change does:
 *  - a mapped source missing at the ref (moved or deleted upstream) — re-point its sync-map.json
 *    entry once the IAS change is on main;
 *  - a dangling $ref held by that mapped file's local copy, which follows from the same miss.
 * A lint failure is reported at its line in the IAS file (the sync lints the stripped text; the
 * line is found by aligning it with the source).
 *
 * Like the sync, it prints paths, SHAs, counts and reasons only, never spec content: its output
 * lands in CI logs.
 *
 * Usage: node scripts/check-sync-guards.mjs --ias <integrator-api-specs checkout>
 *          [--ref HEAD] [--dist-ref origin/dist] [--annotate]
 * --ref defaults to HEAD, the commit checked out (a pull request's merge commit in CI).
 * --annotate prints GitHub Actions ::error / ::warning annotations, so lint failures show on the
 * pull request's diff at their line.
 * Exits 1 on any guard error, 2 on bad arguments or a ref that does not resolve.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { lintLines } from "./lint-schemas.mjs";
import { gitIas, planSync, readSkillFiles } from "./sync-schemas.mjs";

const skillOf = (aiPath) => aiPath.split("/")[1];

/** A line stripping emptied (`p: {}`) as it reads in the source (`p:`). */
const unemptied = (line) => line.replace(/: (?:\{\}|\[\])$/, ":");

/** For each line of `stripped`, its 1-based line in `source`, or null where stripping rewrote it. */
function sourceLineMap(source, stripped) {
	const src = source.split("\n");
	let cursor = 0;
	return stripped.split("\n").map((line) => {
		for (let j = cursor; j < src.length; j++) {
			if (src[j] === line || src[j] === unemptied(line)) {
				cursor = j + 1;
				return j + 1;
			}
		}
		return null;
	});
}

/** One error per IAS file, line and signature, naming every skill the file would ship in. */
function locateLintFailures(lintFindings, ias) {
	const located = new Map();
	for (const { aiPath, iasPath, hit, content } of lintFindings) {
		const toSource = sourceLineMap(ias.read(iasPath), content);
		const lines = lintLines(content).filter((l) => l.name === hit).map((l) => toSource[l.line - 1] ?? null);
		for (const line of lines.length > 0 ? lines : [null]) {
			const key = `${iasPath}:${line}:${hit}`;
			const entry = located.get(key) ?? { file: iasPath, line, reason: hit, skills: new Set() };
			entry.skills.add(skillOf(aiPath));
			located.set(key, entry);
		}
	}
	return [...located.values()].map(({ file, line, reason, skills }) => ({
		file,
		line,
		message: `${reason} (synced into ${[...skills].sort().join(", ")})`,
	}));
}

/**
 * Sort a planSync result into what fails an IAS pull request and what only warns.
 * Returns `{ errors, warnings }`; each item has `message`, and lint errors also `file` (the IAS
 * path) and `line` (null when stripping rewrote the line).
 */
export function guardReport(plan, ias) {
	const moved = plan.findings.filter((f) => f.kind === "missingSource");
	const movedPaths = new Set(moved.map((f) => f.aiPath));
	const knockOn = plan.findings.filter((f) => f.kind === "danglingRef" && movedPaths.has(f.aiPath));
	const lint = plan.findings.filter((f) => f.kind === "lint");
	const reported = new Set([...moved, ...knockOn, ...lint].map((f) => f.message));

	const errors = [
		...locateLintFailures(lint, ias),
		...plan.errors.filter((e) => !reported.has(e)).map((message) => ({ message })),
	];
	const warnings = [
		...moved.map((f) => ({
			message: `${f.iasPath} is missing at ${ias.ref}, and celigo/ai scripts/sync-map.json maps it to ${f.aiPath} — once this change is on main, re-point that entry in celigo/ai`,
		})),
		...knockOn.map((f) => ({
			message: `${f.message} (follows from the missing mapped source; clears when the map entry is re-pointed)`,
		})),
	];
	return { errors, warnings };
}

const escapeData = (s) => s.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
const escapeProperty = (s) => escapeData(s).replaceAll(":", "%3A").replaceAll(",", "%2C");

function printReport({ errors, warnings }, annotate) {
	for (const w of warnings) {
		console.warn(annotate ? `::warning title=Skills sync map::${escapeData(w.message)}` : `WARNING ${w.message}`);
	}
	for (const e of errors) {
		const where = e.file ? `${e.file}${e.line ? `:${e.line}` : ""}: ` : "";
		if (!annotate) console.error(`ERROR ${where}${e.message}`);
		else if (!e.file) console.error(`::error title=Skills sync guard::${escapeData(e.message)}`);
		else {
			const line = e.line ? `,line=${e.line}` : "";
			console.error(`::error file=${escapeProperty(e.file)}${line},title=Skills sync guard::${escapeData(e.message)}`);
		}
	}
}

function resolves(iasDir, ref) {
	try {
		execFileSync("git", ["-C", iasDir, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { stdio: "ignore" });
		return true;
	} catch {
		return false;
	}
}

function main() {
	const args = process.argv.slice(2);
	const opt = (name, fallback) => {
		const i = args.indexOf(name);
		return i === -1 ? fallback : args[i + 1];
	};
	const iasDir = opt("--ias");
	const ref = opt("--ref", "HEAD");
	const distRef = opt("--dist-ref", "origin/dist");
	if (!iasDir || !existsSync(iasDir)) {
		console.error("Pass --ias <path to an integrator-api-specs checkout>.");
		process.exit(2);
	}
	for (const r of [ref, distRef]) {
		if (!resolves(iasDir, r)) {
			console.error(`${r} does not resolve in ${iasDir} — fetch it first.`);
			process.exit(2);
		}
	}

	const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
	const map = JSON.parse(readFileSync(join(repoRoot, "scripts", "sync-map.json"), "utf8"));
	const ias = gitIas(iasDir, ref, distRef);
	const plan = planSync({ map, ias, localFiles: readSkillFiles(repoRoot) });
	const report = guardReport(plan, ias);
	printReport(report, args.includes("--annotate"));

	const summary = `sync guards: ${report.errors.length} error(s), ${report.warnings.length} warning(s) at ${ref} (${ias.sha()})`;
	if (report.errors.length === 0) {
		console.log(summary);
		return;
	}
	console.error(summary);
	console.error("The skills sync copies these files into the public celigo/ai repo and stops on any of these errors —");
	console.error("fix the text in integrator-api-specs (see celigo/ai scripts/sync-schemas.mjs for each guard).");
	process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
