#!/usr/bin/env node
/**
 * Scan the lines a change adds for text that must not reach this public repository.
 *
 * The CLI installs the skills from `main`, so a merged line reaches users at once. This reads
 * `git diff -U0 <base>...<head>`, the lines the head adds since it left the base (a renamed file counts
 * only its changed lines), and tests each added line against five patterns:
 *  - `token`, `machine-path` and `host` fail the check: a credential shape (GitHub, Slack, AWS and `sk-`
 *    keys, a JWT, a private key block), a home folder on macOS, Linux or Windows, and a host that is not
 *    public (an internal, corp or local domain, a private IPv4 address, a celigo.net or celigo.io name);
 *  - `email` (an address outside example.com) and `hex-id` (a whole-word 24-hex id, the shape of a
 *    record id) only warn: most are placeholders, so a reviewer reads them.
 * It prints the pattern, file and line of each hit and never the text that matched, since its output
 * lands in a public CI log.
 *
 * Usage: node scripts/check-added-lines.mjs --base <rev> [--head <rev>] [--annotate]
 * --head defaults to HEAD. --annotate prints GitHub Actions ::error and ::warning annotations, so each
 * hit shows on the diff at its line. Prints one `FAIL <pattern> <file>:<line>` or
 * `WARN <pattern> <file>:<line>` per hit, then the number of added lines and of matching lines per
 * pattern. File names are printed with GitHub's workflow-command escaping.
 * Exits 1 on a token, a machine path or a host, 2 on bad arguments or a revision that does not resolve.
 */
import { execFileSync } from "node:child_process";
import { Buffer } from "node:buffer";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ALLOWED_EMAIL_DOMAIN = "example.com";
const EMAIL = /[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})/g;

// Each regex is written so that its own source line matches none of the patterns (hence `github[_]pat_`):
// this file's lines are scanned like any other added line.
export const PATTERNS = [
	{
		name: "token",
		fails: true,
		test: (text) => /gh[pousr]_|github[_]pat_|xox[abpr]-|AKIA[0-9A-Z]{16}|sk-[A-Za-z0-9]{20,}|eyJ[A-Za-z0-9_-]{10,}\.eyJ|-----BEGIN [A-Z ]*PRIVATE KEY/.test(text),
		message: "This added line looks like a credential. Remove it, and revoke the credential if it is real.",
	},
	{
		name: "machine-path",
		fails: true,
		test: (text) => /(?:\/Users|\/home)\/[^/ ]+\/|[A-Z]:\\Users\\/.test(text),
		message: "This added line holds a path inside someone's home folder. Use a placeholder path.",
	},
	{
		name: "host",
		fails: true,
		test: (text) =>
			/\.(?:internal|corp|local)(?:[^A-Za-z0-9.-]|$)|(?:^|[^0-9.])(?:10\.[0-9]+|192\.168|172\.(?:1[6-9]|2[0-9]|3[01]))\.[0-9]+\.[0-9]+|\.celigo\.(?:net|io)(?:[^A-Za-z0-9-]|$)/.test(
				text,
			),
		message: "This added line names a host that is not public. Use a public host or an example.com name.",
	},
	{
		name: "email",
		fails: false,
		test: (text) => [...text.matchAll(EMAIL)].some((m) => m[1].toLowerCase() !== ALLOWED_EMAIL_DOMAIN),
		message: "This added line holds an e-mail address outside example.com. Check that it is a placeholder.",
	},
	{
		name: "hex-id",
		fails: false,
		test: (text) => /(?<![A-Za-z0-9_])[0-9a-f]{24}(?![A-Za-z0-9_])/.test(text),
		message: "This added line holds a 24-hex id. Check that it is a placeholder and not an account's id.",
	},
];

const C_ESCAPES = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, "\\": 92 };

/** A path as git prints it in a diff header, which C-quotes a name holding a control character, `"` or `\`. */
export function unquotePath(text) {
	if (!text.startsWith('"') || !text.endsWith('"')) return text;
	const chars = [...text.slice(1, -1)];
	const bytes = [];
	for (let i = 0; i < chars.length; i++) {
		if (chars[i] !== "\\") {
			bytes.push(...Buffer.from(chars[i]));
			continue;
		}
		const next = chars[++i] ?? "\\";
		if (/^[0-7]$/.test(next)) {
			bytes.push(Number.parseInt(chars.slice(i, i + 3).join(""), 8));
			i += 2;
		} else {
			bytes.push(C_ESCAPES[next] ?? next.codePointAt(0));
		}
	}
	return Buffer.from(bytes).toString("utf8");
}

/** The new-side path of a `+++ ` header (git adds a tab after a name with a space in it). */
function headerPath(text) {
	const path = unquotePath(text.replace(/\t$/, ""));
	return path.startsWith("b/") ? path.slice(2) : path;
}

/**
 * The lines a unified diff adds, as `{ file, line, text }` with `line` the line in the new file. Hunk
 * lengths are counted, so an added line that itself starts with `++ ` is read as content, not a header.
 */
export function addedLines(diff) {
	const added = [];
	let file = null;
	let line = 0;
	let oldLeft = 0;
	let newLeft = 0;
	for (const row of diff.split("\n")) {
		if (oldLeft > 0 || newLeft > 0) {
			if (row.startsWith("+")) {
				if (file !== null) added.push({ file, line, text: row.slice(1) });
				line++;
				newLeft--;
			} else if (row.startsWith("-")) {
				oldLeft--;
			} else if (row.startsWith(" ")) {
				line++;
				oldLeft--;
				newLeft--;
			}
			continue;
		}
		const hunk = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(row);
		if (hunk) {
			oldLeft = Number(hunk[1] ?? 1);
			line = Number(hunk[2]);
			newLeft = Number(hunk[3] ?? 1);
		} else if (row.startsWith("diff --git ")) {
			file = null;
		} else if (row.startsWith("+++ ")) {
			file = row === "+++ /dev/null" ? null : headerPath(row.slice(4));
		}
	}
	return added;
}

/** The names of the patterns one line matches, in the order of PATTERNS. */
export function matchingPatterns(text) {
	return PATTERNS.filter((pattern) => pattern.test(text)).map((pattern) => pattern.name);
}

/** Every hit in a diff as `{ file, line, pattern }`, in diff order, and the number of added lines. */
export function scanDiff(diff) {
	const lines = addedLines(diff);
	const hits = lines.flatMap(({ file, line, text }) => matchingPatterns(text).map((pattern) => ({ file, line, pattern })));
	return { added: lines.length, hits };
}

/** GitHub's workflow-command data escaping (`%`, CR, LF), widened to every control and line-separator character. */
const escapeData = (text) => String(text).replace(/[%\x00-\x1f\x7f-\x9f\u2028\u2029]/g, (ch) => encodeURIComponent(ch));
const escapeProperty = (text) => escapeData(text).replaceAll(":", "%3A").replaceAll(",", "%2C");

const byName = new Map(PATTERNS.map((pattern) => [pattern.name, pattern]));

function printResult({ added, hits }, annotate) {
	for (const hit of hits) {
		const pattern = byName.get(hit.pattern);
		const where = `${escapeData(hit.file)}:${hit.line}`;
		if (pattern.fails) console.error(`FAIL ${hit.pattern} ${where}`);
		else console.log(`WARN ${hit.pattern} ${where}`);
		if (annotate) {
			const level = pattern.fails ? "error" : "warning";
			console.log(`::${level} file=${escapeProperty(hit.file)},line=${hit.line},title=Added-line scan (${hit.pattern})::${pattern.message}`);
		}
	}
	const counts = PATTERNS.map(({ name }) => `${name}=${hits.filter((hit) => hit.pattern === name).length}`);
	const summary = `added=${added} ${counts.join(" ")}`;
	if (hits.some((hit) => byName.get(hit.pattern).fails)) console.error(summary);
	else console.log(summary);
}

/** The commit a revision names, or null when it does not resolve (or looks like an option). */
function resolveCommit(repoRoot, rev) {
	if (!rev || rev.startsWith("-")) return null;
	try {
		return execFileSync("git", ["-C", repoRoot, "rev-parse", "--verify", "--quiet", `${rev}^{commit}`], {
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
		}).trim();
	} catch {
		return null;
	}
}

function gitDiff(repoRoot, base, head) {
	const args = [
		"-C", repoRoot, "-c", "core.quotePath=false", "diff",
		"--no-color", "--no-ext-diff", "--no-textconv", "--find-renames", "-U0", "--src-prefix=a/", "--dst-prefix=b/",
		`${base}...${head}`, "--",
	];
	return execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 28 });
}

function main() {
	const args = process.argv.slice(2);
	const opt = (name, fallback) => {
		const i = args.indexOf(name);
		return i === -1 ? fallback : args[i + 1];
	};
	const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
	const revs = { base: opt("--base"), head: opt("--head", "HEAD") };
	const commits = {};
	for (const [name, rev] of Object.entries(revs)) {
		commits[name] = resolveCommit(repoRoot, rev);
		if (!commits[name]) {
			console.error(`check-added-lines: pass --${name} <a revision that names a commit in this repository> (got ${escapeData(rev ?? "nothing")}).`);
			process.exit(2);
		}
	}
	console.log(`check-added-lines: ${commits.base.slice(0, 12)}...${commits.head.slice(0, 12)}`);
	const result = scanDiff(gitDiff(repoRoot, commits.base, commits.head));
	printResult(result, args.includes("--annotate"));
	if (result.hits.some((hit) => byName.get(hit.pattern).fails)) {
		console.error("\nEach FAIL names an added line that must not reach this public repository: remove the value, and revoke it if it is a real credential.");
		process.exit(1);
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
