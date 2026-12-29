#!/usr/bin/env node
/**
 * Scan the lines a change adds for text that must not reach this public repository.
 *
 * The CLI installs the skills from `main`, so a merged line reaches users at once. This reads
 * `git diff -U0 <base>...<head>`, the lines the head adds since it left the base (a renamed file counts
 * only its changed lines), and tests each added line against six patterns:
 *  - `token`, `machine-path` and `host` fail the check: a credential shape (GitHub, Slack, AWS and `sk-`
 *    keys, a JWT, a private key block), a home folder on macOS, Linux or Windows, and an infrastructure
 *    host (a celigo.net or celigo.io name, a Kubernetes service name with real names in it, a cloud
 *    instance-metadata address or name, a cloud provider's internal DNS name, a host named after a
 *    tooling product), which is ours or a cloud's wherever it is written;
 *  - `private-host` (a private IPv4 address in 10/8, 172.16/12 or 192.168/16, or a name ending in local,
 *    corp or internal, in any case) is what a customer's on-prem system is called, so it only warns on a
 *    line of skill content: under skills/, mcp/ or commands/, and not in a YAML comment. It fails anywhere
 *    else (scripts, workflows, the repository's own files), where no customer example belongs. A line
 *    that names an infrastructure host is reported as `host` only;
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
 * Exits 1 on any FAIL, 2 on bad arguments or a revision that does not resolve.
 */
import { execFileSync } from "node:child_process";
import { Buffer } from "node:buffer";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ALLOWED_EMAIL_DOMAIN = "example.com";
const EMAIL = /[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})/g;

// A dot-separated name. A label may be a template token (`*`, `<name>`, `{name}`, `{{ name }}`, `${name}`).
const LABEL = String.raw`(?:[a-z0-9](?:[a-z0-9_-]*[a-z0-9])?|\*|<[a-z0-9_-]+>|\{\{?\s*[a-z0-9_.-]+\s*\}?\}|\$\{?[a-z0-9_]+\}?)`;
const DOTTED_NAME = new RegExp(String.raw`(?<![a-z0-9_.-])(?:${LABEL}\.)+[a-z][a-z0-9-]*(?![a-z0-9_-]|\.[a-z0-9*<{$])`, "gi");
const PLACEHOLDER_WORDS = new Set([
	"example", "foo", "bar", "baz", "namespace", "hostname", "my-service", "your-service", "service-name", "my-svc",
	"my-namespace", "your-namespace", "my-host", "your-host", "host-name", "my-server", "your-server", "my-app",
	"your-app", "app-name",
]);
const DOCUMENTATION_TLDS = new Set(["example", "invalid", "test", "localhost"]);
const PRIVATE_TLDS = new Set(["internal", "corp", "local"]);
const TOOL_LABEL = /(?:^|-)(?:jenkins|splunk|grafana|argocd|argo-cd|vault|kibana|sonarqube|prometheus|alertmanager)\d*(?:-|$)/;
const IPV6_FD00 = /(?<![0-9a-f:])fd00:[0-9a-f:]+/gi;
const METADATA_IPV6_GROUPS = [0xfd00, 0xec2, 0, 0, 0, 0, 0, 0x254];
const PRIVATE_HOST = /\.(?:internal|corp|local)(?:[^A-Za-z0-9.-]|$)|(?:^|[^0-9.])(?:10\.[0-9]+|192\.168|172\.(?:1[6-9]|2[0-9]|3[01]))\.[0-9]+\.[0-9]+/i;
const YAML_COMMENT = /(?:^|[ \t])#/;

const isPlaceholder = (label) => /^[*<{$]/.test(label) || PLACEHOLDER_WORDS.has(label);
const realLabels = (labels) => labels.some((label) => !isPlaceholder(label));

/**
 * Whether a dot-separated name is infrastructure, ours or a cloud's, by its shape alone: a cloud metadata
 * name or any name under google and internal, a Kubernetes service name (`<name>.<namespace>.svc`, alone or
 * followed by the cluster domain), a cloud provider's internal DNS name (ending in ec2 or compute and then
 * internal, or `<vm>.c.<project>` and then internal), or a host with a tooling product's name as a label
 * below its domain, or as any label of a name ending in internal, corp or local. A service or cloud DNS name
 * whose own labels are all placeholders is a pattern, not a host, and a name under example.com, example.org,
 * example.net or a documentation top-level name (example, invalid, test, localhost) is never infrastructure.
 */
export function isInfrastructureName(name) {
	const labels = name.toLowerCase().split(".");
	const n = labels.length;
	const at = (i) => labels[n - 1 - i];
	if (DOCUMENTATION_TLDS.has(at(0)) || (at(1) === "example" && ["com", "org", "net"].includes(at(0)))) return false;
	if ((at(0) === "goog" && at(1) === "metadata" && n === 2) || (at(0) === "internal" && at(1) === "google")) return true;
	const clusterLocal = at(0) === "local" && at(1) === "cluster";
	const svcAt = clusterLocal ? n - 3 : n - 1;
	if (labels[svcAt] === "svc" && (clusterLocal || svcAt >= 2)) return realLabels(labels.slice(0, svcAt));
	if (clusterLocal) return realLabels(labels.slice(0, n - 2));
	if (at(0) === "internal" && n >= 3 && (at(1) === "ec2" || at(1) === "compute")) return realLabels(labels.slice(0, n - 2));
	if (at(0) === "internal" && n >= 4 && at(2) === "c") return realLabels([...labels.slice(0, n - 3), at(1)]);
	const belowDomain = PRIVATE_TLDS.has(at(0)) ? labels.slice(0, -1) : labels.slice(0, -2);
	return belowDomain.some((label) => TOOL_LABEL.test(label));
}

/** Whether an IPv6 address is the EC2 instance-metadata address, in any spelling: compressed, expanded or zero-padded. */
export function isMetadataIpv6(address) {
	const [head, tail, extra] = address.toLowerCase().split("::");
	if (extra !== undefined) return false;
	const left = head.split(":");
	const right = tail ? tail.split(":") : [];
	const zeros = tail === undefined ? 0 : 8 - left.length - right.length;
	if (tail === undefined ? left.length !== 8 : zeros < 1) return false;
	const groups = [...left, ...Array(zeros).fill("0"), ...right];
	return groups.every((group, i) => /^[0-9a-f]{1,4}$/.test(group) && Number.parseInt(group, 16) === METADATA_IPV6_GROUPS[i]);
}

/**
 * Whether the private-network hosts on this added line can be a customer's on-prem examples: the line is skill
 * content (skills/, mcp/, commands/) and, in a YAML file, holds none after a whitespace-then-`#` comment
 * marker. A YAML comment is a note, not an example. A ` #` inside a quoted value reads as a comment too, which
 * only makes the check stricter.
 */
export function allowsCustomerHost(file, text) {
	if (!/^(?:skills|mcp|commands)\//.test(file)) return false;
	const comment = /\.ya?ml$/i.test(file) ? YAML_COMMENT.exec(text) : null;
	return !comment || !PRIVATE_HOST.test(text.slice(comment.index));
}

const always = () => "error";
const warnOnly = () => "warning";
const DOCUMENTATION_HOSTS = "a documentation range (192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24) or an .example name";

// Each regex is written so that its own source line matches none of the patterns (hence `github[_]pat_`):
// this file's lines are scanned like any other added line.
// `level(file, text)` is "error" for a hit that fails the check and "warning" for one that only warns.
export const PATTERNS = [
	{
		name: "token",
		level: always,
		test: (text) => /gh[pousr]_|github[_]pat_|xox[abpr]-|AKIA[0-9A-Z]{16}|sk-[A-Za-z0-9]{20,}|eyJ[A-Za-z0-9_-]{10,}\.eyJ|-----BEGIN [A-Z ]*PRIVATE KEY/.test(text),
		message: { error: "This added line looks like a credential. Remove it, and revoke the credential if it is real." },
	},
	{
		name: "machine-path",
		level: always,
		test: (text) => /(?:\/Users|\/home)\/[^/ ]+\/|[A-Z]:\\Users\\/.test(text),
		message: { error: "This added line holds a path inside someone's home folder. Use a placeholder path." },
	},
	{
		name: "host",
		level: always,
		test: (text) =>
			/\.celigo\.(?:net|io)(?:[^A-Za-z0-9-]|$)|(?<![0-9.])(?:169\.254\.(?:169\.254|170\.2)|100\.100\.100\.200)(?![0-9]|\.[0-9])/i.test(text) ||
			[...text.matchAll(IPV6_FD00)].some((m) => isMetadataIpv6(m[0])) ||
			[...text.matchAll(DOTTED_NAME)].some((m) => isInfrastructureName(m[0])),
		message: {
			error:
				"This added line names an infrastructure host: a celigo.net or celigo.io name, a Kubernetes service name, a cloud metadata address or name, a cloud provider's internal DNS name, or a host named after a tooling product. Describe it by kind, or use an example.com name.",
		},
	},
	{
		name: "private-host",
		level: (file, text) => (allowsCustomerHost(file, text) ? "warning" : "error"),
		test: (text) => PRIVATE_HOST.test(text),
		message: {
			warning: `This added line names a private-network host (a private IPv4 address, or a name ending in local, corp or internal), allowed in skill content as a customer's on-prem example. Check that it is invented, not copied from an account; ${DOCUMENTATION_HOSTS} is better still.`,
			error: `This added line names a private-network host (a private IPv4 address, or a name ending in local, corp or internal) outside skill content or in a YAML comment, where no customer example belongs. Use ${DOCUMENTATION_HOSTS}.`,
		},
	},
	{
		name: "email",
		level: warnOnly,
		test: (text) => [...text.matchAll(EMAIL)].some((m) => m[1].toLowerCase() !== ALLOWED_EMAIL_DOMAIN),
		message: { warning: "This added line holds an e-mail address outside example.com. Check that it is a placeholder." },
	},
	{
		name: "hex-id",
		level: warnOnly,
		test: (text) => /(?<![A-Za-z0-9_])[0-9a-f]{24}(?![A-Za-z0-9_])/.test(text),
		message: { warning: "This added line holds a 24-hex id. Check that it is a placeholder and not an account's id." },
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

/**
 * The names of the patterns one line matches, in the order of PATTERNS. A line that names an infrastructure
 * host is not also read as a customer's private-network example: ours decides first.
 */
export function matchingPatterns(text) {
	const names = PATTERNS.filter((pattern) => pattern.test(text)).map((pattern) => pattern.name);
	return names.includes("host") ? names.filter((name) => name !== "private-host") : names;
}

const byName = new Map(PATTERNS.map((pattern) => [pattern.name, pattern]));

/** Every hit in a diff as `{ file, line, pattern, level }`, in diff order, and the number of added lines. */
export function scanDiff(diff) {
	const lines = addedLines(diff);
	const hits = lines.flatMap(({ file, line, text }) =>
		matchingPatterns(text).map((pattern) => ({ file, line, pattern, level: byName.get(pattern).level(file, text) })),
	);
	return { added: lines.length, hits };
}

/** GitHub's workflow-command data escaping (`%`, CR, LF), widened to every control and line-separator character. */
const escapeData = (text) => String(text).replace(/[%\x00-\x1f\x7f-\x9f\u2028\u2029]/g, (ch) => encodeURIComponent(ch));
const escapeProperty = (text) => escapeData(text).replaceAll(":", "%3A").replaceAll(",", "%2C");

const fails = (hits) => hits.some((hit) => hit.level === "error");

function printResult({ added, hits }, annotate) {
	for (const hit of hits) {
		const where = `${escapeData(hit.file)}:${hit.line}`;
		if (hit.level === "error") console.error(`FAIL ${hit.pattern} ${where}`);
		else console.log(`WARN ${hit.pattern} ${where}`);
		if (annotate) {
			const message = byName.get(hit.pattern).message[hit.level];
			console.log(`::${hit.level} file=${escapeProperty(hit.file)},line=${hit.line},title=Added-line scan (${hit.pattern})::${message}`);
		}
	}
	const counts = PATTERNS.map(({ name }) => `${name}=${hits.filter((hit) => hit.pattern === name).length}`);
	const summary = `added=${added} ${counts.join(" ")}`;
	if (fails(hits)) console.error(summary);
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
	if (fails(result.hits)) {
		console.error("\nEach FAIL names an added line that must not reach this public repository: remove the value, and revoke it if it is a real credential.");
		process.exit(1);
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
