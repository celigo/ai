import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	PATTERNS,
	addedLines,
	allowsCustomerHost,
	isInfrastructureName,
	isMetadataIpv6,
	matchingPatterns,
	scanDiff,
	unquotePath,
} from "./check-added-lines.mjs";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "check-added-lines.mjs");

// Every shape is joined at run time, so this file's own lines match none of the patterns it tests.
const FAILING = {
	token: [
		"gh" + "p_" + "x".repeat(36),
		"github" + "_pat_" + "x".repeat(22),
		"xo" + "xb-1234",
		"AK" + "IA" + "ABCDEFGHIJKLMNOP",
		"sk" + "-" + "x".repeat(24),
		"ey" + "J" + "x".repeat(12) + ".ey" + "Jb",
		"-----BEGIN " + "RSA PRIVATE KEY-----",
	],
	"machine-path": ["/Us" + "ers/someone/notes.md", "cd /ho" + "me/someone/.ssh", "C:" + "\\Users\\someone\\notes.md"],
	host: ["api.celi" + "go.net", "x.celi" + "go.io/path", "postgres.default.s" + "vc", "jen" + "kins.acme.com", "https://grafana" + "-prod.acme.io/d/x"],
};
// Infrastructure shapes under a name ending in internal, corp or local: ours decides, so they are host only.
const INFRASTRUCTURE_PRIVATE = [
	"redis.cache.svc.cluster.lo" + "cal:6379",
	"metadata.google.inter" + "nal",
	"METADATA.GOOGLE.INTER" + "NAL",
	"time.google.inter" + "nal",
	"ip-10-0-0-1.ec2.inter" + "nal",
	"ip-10-0-0-1.us-west-2.compute.inter" + "nal",
	"vm-1.us-central1-a.c.proj-1.inter" + "nal",
	"jen" + "kins.prod.inter" + "nal",
	"jenkins.inter" + "nal",
	"JENKINS.INTER" + "NAL",
	"argo" + "cd.ops.co" + "rp",
	"splunk" + "-us.ops.lo" + "cal",
];
const METADATA_IPV6 = ["[fd00:ec2::" + "254]", "fd00:ec2:0:0:0:0:0:" + "254", "fd00:0ec2::" + "254", "http://[fd00:ec2::0" + "254]/latest/", "FD00:EC2::" + "254"];
const METADATA_ADDRESSES = ["http://169.25" + "4.169.254/latest/", "169.25" + "4.170.2", "100.100.10" + "0.200", ...METADATA_IPV6, "metadata.go" + "og"];
// A customer's on-prem systems: connection hosts, JDBC, SFTP and AS2 URLs, in either case.
const PRIVATE = [
	"host: 192.16" + "8.1.50",
	"sqlserver.corp.lo" + "cal",
	"jdbc:oracle:thin:@10." + "1.2.3:1521/ORCL",
	"sftp://ftp.acme.lo" + "cal/exports",
	"http://172.2" + "0.0.5:4080/as2",
	"db01.acme.inter" + "nal",
	"pg.acme.co" + "rp",
	"SQLSERVER.CORP.LO" + "CAL",
	"server: PG.ACME.CO" + "RP",
];
const WARNING = {
	email: ["someone" + "@" + "acme.test", "a" + "@" + "mail.example.com"],
	"hex-id": ["ab".repeat(12), '"_id": "' + "0123456789".repeat(2) + 'abcd"'],
};
const CLEAN = [
	"someone@example.com and Someone@Example.COM",
	"npm install @celigo/celigo-cli@2026.12.5",
	"https://api.integrator.io/v1/flows on localhost",
	"version 1.10.2.3, the subnet 10.0.0, a name.local-thing",
	"the ghp prefix, a bare JWT header " + "ey" + "JhbGciOiJIUzI1NiJ9...",
	"a".repeat(25),
	"AB".repeat(12),
	"_" + "ab".repeat(12),
	"<service>.<namespace>.svc and my-service.my-namespace.svc, but not foo.svc",
	"jenkins.example.com, grafana.acme.test, a vault and the metadata.google.com docs",
	"plugins.jenkins.io, jenkins.io, grafana.com and mygrafana.acme.com",
	"fd00:ec2::253, fd00:ec2:1::254 and fd00:ec2::",
	"netsuite.internalId and record.internalId",
];

test("PATTERNS fail on a token, a machine path and an infrastructure host, and warn on a private host only in skill content", () => {
	const levels = (file, text = "x") => PATTERNS.map((p) => [p.name, p.level(file, text)]);
	assert.deepEqual(levels("skills/a/SKILL.md"), [
		["token", "error"],
		["machine-path", "error"],
		["host", "error"],
		["private-host", "warning"],
		["email", "warning"],
		["hex-id", "warning"],
	]);
	for (const [file, text] of [["scripts/a.mjs"], [".github/workflows/a.yml"], ["skills/a/references/s.yml", `  # ${PRIVATE[0]}`]]) {
		assert.deepEqual(levels(file, text).map(([, level]) => level), ["error", "error", "error", "error", "warning", "warning"], file);
	}
});

test("matchingPatterns names each pattern a bad shape matches, and none for placeholders and public text", () => {
	for (const [name, shapes] of Object.entries({ ...FAILING, ...WARNING, host: [...FAILING.host, ...METADATA_ADDRESSES], "private-host": PRIVATE })) {
		for (const shape of shapes) assert.deepEqual(matchingPatterns(`text ${shape} text`), [name], shape);
	}
	for (const shape of INFRASTRUCTURE_PRIVATE) assert.deepEqual(matchingPatterns(`text ${shape} text`), ["host"], shape);
	assert.deepEqual(matchingPatterns("*.svc.cluster.lo" + "cal"), ["private-host"]);
	for (const text of CLEAN) assert.deepEqual(matchingPatterns(text), [], text);
	assert.deepEqual(matchingPatterns(`${FAILING.host[0]} ${WARNING.email[0]}`), ["host", "email"]);
	assert.deepEqual(matchingPatterns(`${FAILING.host[0]} ${PRIVATE[0]}`), ["host"]);
});

test("isMetadataIpv6 reads the metadata address in any spelling, and no other address", () => {
	for (const address of METADATA_IPV6) assert.equal(isMetadataIpv6(address.replace(/^\D*\[|\].*$/g, "")), true, address);
	for (const address of ["fd00:ec2::253", "fd00:ec2:1::254", "fd00:ec2::", "fd00:ec2:0:0:0:0:254", "fd00:ec2:0:0:0:0:0:0:254", "fd00:ec2::1::254", "fd00:ec2::00254", "fd00::"]) {
		assert.equal(isMetadataIpv6(address), false, address);
	}
});

test("isInfrastructureName tells a service, metadata, cloud DNS or tooling name from a customer's host, a placeholder and a documentation name", () => {
	const infrastructure = [
		"postgres.default.s" + "vc",
		"api.cluster.lo" + "cal",
		...INFRASTRUCTURE_PRIVATE.map((shape) => shape.replace(/:\d+$/, "")),
		"metadata.go" + "og",
		"jen" + "kins.acme.com",
		"grafana" + "-prod.acme.io",
		"ci.vault" + "2.acme.com",
		"*.google.inter" + "nal",
	];
	const not = [
		"<service>.<namespace>.svc",
		"my-service.my-namespace.svc.cluster.lo" + "cal",
		"*.svc.cluster.lo" + "cal",
		"*.ec2.inter" + "nal",
		"<vm>.c.<project>.inter" + "nal",
		"foo.svc",
		"db01.acme.inter" + "nal",
		"sqlserver.corp.lo" + "cal",
		"jenkins.example.com",
		"grafana.acme.test",
		"jen" + "kins.io",
		"plugins.jenkins.io",
		"mygrafana.acme.com",
		"vaulted.acme.co" + "rp",
		"netsuite.internalId",
	];
	for (const name of infrastructure) assert.equal(isInfrastructureName(name), true, name);
	for (const name of not) assert.equal(isInfrastructureName(name), false, name);
});

test("allowsCustomerHost allows a host in skill content that is not in a YAML comment, and nothing else", () => {
	const yaml = "skills/a/references/s.yml";
	for (const [file, text] of [
		["skills/a/SKILL.md", `# A heading with ${PRIVATE[1]}`],
		[yaml, "host: x  # trailing note"],
		[yaml, `${PRIVATE[0]} # note`],
		[yaml, `url: http://${PRIVATE[1]}/#section`],
		[yaml, "# a note with no host"],
		["mcp/resources/a.md", "x"],
		["commands/a.md", "x"],
	]) {
		assert.equal(allowsCustomerHost(file, text), true, `${file}: ${text}`);
	}
	for (const [file, text] of [
		[yaml, `# ${PRIVATE[1]}`],
		["skills/a/references/s.YAML", `    # ${PRIVATE[7]}`],
		[yaml, `type: string  # our box ${PRIVATE[2]}`],
		["mcp/a.yaml", `x: y\t# ${PRIVATE[5].toUpperCase()}`],
		// A quoted ` #` reads as a comment: an accepted false alarm on the strict side.
		[yaml, `example: "Server #1 at ${PRIVATE[6]}"`],
		["scripts/a.mjs", "x"],
		[".github/workflows/a.yml", "x"],
		["README.md", "x"],
		["docs/a.md", "x"],
		["skills-extra/a.md", "x"],
	]) {
		assert.equal(allowsCustomerHost(file, text), false, `${file}: ${text}`);
	}
});

test("unquotePath reads git's C-quoted names, octal UTF-8 bytes included, and leaves a plain name alone", () => {
	assert.equal(unquotePath('"b/q\\"t.md"'), 'b/q"t.md');
	assert.equal(unquotePath('"b/n\\nl\\t\\\\.md"'), "b/n\nl\t\\.md");
	assert.equal(unquotePath('"b/\\303\\251.md"'), "b/\u00e9.md");
	assert.equal(unquotePath("b/a b.md"), "b/a b.md");
});

test("addedLines reads each file's added lines at their new line numbers, counting hunks so a ++ line is content", () => {
	const diff = [
		"diff --git a/skills/a/SKILL.md b/skills/a/SKILL.md",
		"index 1111111..2222222 100644",
		"--- a/skills/a/SKILL.md",
		"+++ b/skills/a/SKILL.md",
		"@@ -2,0 +3,2 @@ heading",
		"+first",
		"++++ b/not-a-header",
		"@@ -10,2 +12 @@",
		"---- a/not-a-header",
		"-old",
		"+new",
		"\\ No newline at end of file",
		"diff --git a/gone.md b/gone.md",
		"deleted file mode 100644",
		"--- a/gone.md",
		"+++ /dev/null",
		"@@ -1 +0,0 @@",
		"-bye",
		"diff --git a/a b.md b/a b.md",
		"new file mode 100644",
		"--- /dev/null",
		"+++ b/a b.md\t",
		"@@ -0,0 +1 @@",
		"+spaced",
		'diff --git "a/q\\"t.md" "b/q\\"t.md"',
		'+++ "b/q\\"t.md"',
		"@@ -0,0 +1 @@",
		"+quoted",
		"",
	].join("\n");
	assert.deepEqual(addedLines(diff), [
		{ file: "skills/a/SKILL.md", line: 3, text: "first" },
		{ file: "skills/a/SKILL.md", line: 4, text: "+++ b/not-a-header" },
		{ file: "skills/a/SKILL.md", line: 12, text: "new" },
		{ file: "a b.md", line: 1, text: "spaced" },
		{ file: 'q"t.md', line: 1, text: "quoted" },
	]);
});

test("scanDiff lists every hit at its file and line and counts the added lines", () => {
	const diff = [
		"diff --git a/x.md b/x.md",
		"--- a/x.md",
		"+++ b/x.md",
		"@@ -0,0 +1,3 @@",
		"+clean",
		`+${FAILING.token[0]}`,
		`+${WARNING["hex-id"][0]} ${WARNING.email[0]}`,
	].join("\n");
	assert.deepEqual(scanDiff(diff), {
		added: 3,
		hits: [
			{ file: "x.md", line: 2, pattern: "token", level: "error" },
			{ file: "x.md", line: 3, pattern: "email", level: "warning" },
			{ file: "x.md", line: 3, pattern: "hex-id", level: "warning" },
		],
	});
	const placed = (file) => scanDiff([`+++ b/${file}`, "@@ -0,0 +1 @@", `+${PRIVATE[0]}`].join("\n")).hits;
	assert.deepEqual(placed("skills/a/SKILL.md"), [{ file: "skills/a/SKILL.md", line: 1, pattern: "private-host", level: "warning" }]);
	assert.deepEqual(placed("scripts/a.mjs"), [{ file: "scripts/a.mjs", line: 1, pattern: "private-host", level: "error" }]);
});

/**
 * A repository holding a copy of the script: a base commit with `before` (path → text), then a head
 * commit that applies `after` (path → text, or null to delete). Returns its path.
 */
function repoWithChange(before, after) {
	// The script runs main() only when argv[1] is its own resolved path, so the folder must not sit behind a symlink.
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "check-added-lines-test-")));
	const git = (...args) => execFileSync("git", ["-C", dir, ...args], { stdio: "ignore" });
	const commit = () => git("-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "x");
	const write = (files) => {
		for (const [path, text] of Object.entries(files)) {
			if (text === null) rmSync(join(dir, path));
			else {
				mkdirSync(dirname(join(dir, path)), { recursive: true });
				writeFileSync(join(dir, path), text);
			}
		}
	};
	git("init", "-q");
	mkdirSync(join(dir, "scripts"));
	copyFileSync(SCRIPT, join(dir, "scripts", "check-added-lines.mjs"));
	write(before);
	git("add", "-A");
	commit();
	write(after);
	git("add", "-A");
	commit();
	return dir;
}

function runOnChange(before, after, args = ["--base", "HEAD~1", "--annotate"]) {
	const dir = repoWithChange(before, after);
	try {
		return spawnSync(process.execPath, [join(dir, "scripts", "check-added-lines.mjs"), ...args], { encoding: "utf8" });
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

test("the script exits 0 on a clean change, reading only added lines and not a moved file's old ones", () => {
	const old = `keep\n${FAILING.host[0]}\n`;
	const r = runOnChange({ "a.md": old, "old/b.md": `${FAILING["machine-path"][0]}\nsame\nsame\n` }, { "a.md": `${old}new line\n`, "old/b.md": null, "new/b.md": `${FAILING["machine-path"][0]}\nsame\nsame\n` });
	assert.equal(r.status, 0, r.stderr);
	assert.match(r.stdout, /^check-added-lines: [0-9a-f]{12}\.\.\.[0-9a-f]{12}\nadded=1 token=0 machine-path=0 host=0 private-host=0 email=0 hex-id=0\n$/);
});

test("the script exits 1 on a token, a machine path or an infrastructure host, warns on an e-mail and a hex id, and never prints the text", () => {
	const lines = ["ok", FAILING.token[0], FAILING["machine-path"][0], FAILING.host[2], WARNING.email[0], WARNING["hex-id"][0], INFRASTRUCTURE_PRIVATE[8], METADATA_IPV6[1]];
	const r = runOnChange({ "skills/a/SKILL.md": "ok\n" }, { "skills/a/SKILL.md": `${lines.join("\n")}\n` });
	assert.equal(r.status, 1);
	assert.match(r.stderr, /^FAIL token skills\/a\/SKILL\.md:2$/m);
	assert.match(r.stderr, /^FAIL machine-path skills\/a\/SKILL\.md:3$/m);
	for (const line of [4, 7, 8]) assert.match(r.stderr, new RegExp(`^FAIL host skills/a/SKILL\\.md:${line}$`, "m"));
	assert.match(r.stdout, /^WARN email skills\/a\/SKILL\.md:5$/m);
	assert.match(r.stdout, /^WARN hex-id skills\/a\/SKILL\.md:6$/m);
	assert.match(r.stderr, /^added=7 token=1 machine-path=1 host=3 private-host=0 email=1 hex-id=1$/m);
	assert.match(r.stdout, /^::error file=skills\/a\/SKILL\.md,line=2,title=Added-line scan \(token\)::This added line looks like a credential/m);
	assert.match(r.stdout, /^::warning file=skills\/a\/SKILL\.md,line=6,title=Added-line scan \(hex-id\)::/m);
	for (const text of lines.slice(1)) assert.ok(!`${r.stdout}${r.stderr}`.includes(text), "a matched value was printed");
});

test("the script exits 0 when the change only warns, on-prem hosts in skill content included", () => {
	const r = runOnChange(
		{ "a.md": "x\n", "skills/a/SKILL.md": "x\n" },
		{ "a.md": `x\n${WARNING.email[0]}\n`, "skills/a/SKILL.md": `x\n${PRIVATE.join("\n")}\n`, "mcp/a.md": `${PRIVATE[0]}\n`, "commands/a.md": `${PRIVATE[1]}\n` },
	);
	assert.equal(r.status, 0, r.stderr);
	assert.match(r.stdout, /^WARN email a\.md:2$/m);
	assert.match(r.stdout, /^::warning file=a\.md,line=2,/m);
	for (let line = 2; line <= PRIVATE.length + 1; line++) assert.match(r.stdout, new RegExp(`^WARN private-host skills/a/SKILL\\.md:${line}$`, "m"));
	assert.match(r.stdout, /^WARN private-host mcp\/a\.md:1$/m);
	assert.match(r.stdout, /^WARN private-host commands\/a\.md:1$/m);
	assert.match(r.stdout, /^::warning file=skills\/a\/SKILL\.md,line=2,title=Added-line scan \(private-host\)::.*customer's on-prem example/m);
	assert.match(r.stdout, new RegExp(`^added=${PRIVATE.length + 3} token=0 machine-path=0 host=0 private-host=${PRIVATE.length + 2} email=1 hex-id=0$`, "m"));
	for (const text of PRIVATE) assert.ok(!r.stdout.includes(text), "a matched value was printed");
});

test("the script exits 1 on a private host, in either case, outside skill content or in a YAML comment", () => {
	const r = runOnChange(
		{ "x.md": "x\n" },
		{
			"skills/a/references/s.yml": `host: ${PRIVATE[2]}\n# ${PRIVATE[3]}\ntype: string  # our box ${PRIVATE[4]}\nport: 1521 # ${PRIVATE[7]}\nurl: ${PRIVATE[4]} # note\n`,
			"scripts/a.mjs": `// ${PRIVATE[4]}\n// ${PRIVATE[8]}\n`,
			".github/workflows/w.yml": `# ${PRIVATE[5]}\n`,
			"README.md": `${PRIVATE[6]}\n`,
		},
	);
	assert.equal(r.status, 1);
	assert.match(r.stdout, /^WARN private-host skills\/a\/references\/s\.yml:1$/m);
	assert.match(r.stdout, /^WARN private-host skills\/a\/references\/s\.yml:5$/m);
	const failing = ["skills/a/references/s.yml:2", "skills/a/references/s.yml:3", "skills/a/references/s.yml:4", "scripts/a.mjs:1", "scripts/a.mjs:2"];
	for (const where of [...failing, ".github/workflows/w.yml:1", "README.md:1"]) {
		assert.match(r.stderr, new RegExp(`^FAIL private-host ${where.replaceAll(".", "\\.")}$`, "m"));
	}
	assert.match(r.stdout, /^::error file=scripts\/a\.mjs,line=1,title=Added-line scan \(private-host\)::.*where no customer example belongs/m);
});

test("the script escapes a file name with a newline, so no output line starts a workflow command of its own", () => {
	const name = "a\n::warning::INJECTED.md";
	const r = runOnChange({ "x.md": "x\n" }, { [name]: `${FAILING.token[0]}\n` });
	assert.equal(r.status, 1);
	const commands = `${r.stdout}${r.stderr}`.split(/\r\n|\r|\n/).filter((line) => line.startsWith("::"));
	assert.deepEqual(commands, [
		"::error file=a%0A%3A%3Awarning%3A%3AINJECTED.md,line=1,title=Added-line scan (token)::This added line looks like a credential. Remove it, and revoke the credential if it is real.",
	]);
	assert.match(r.stderr, /^FAIL token a%0A::warning::INJECTED\.md:1$/m);
});

test("the script exits 2 without a base, with one that looks like an option, or with one that does not resolve", () => {
	for (const args of [[], ["--base"], ["--base", "--output=x"], ["--base", "no-such-ref"], ["--base", "HEAD~1", "--head", "nope"]]) {
		const r = runOnChange({ "a.md": "x\n" }, { "a.md": "y\n" }, args);
		assert.equal(r.status, 2, `${args.join(" ")}: ${r.stderr}`);
		assert.match(r.stderr, /^check-added-lines: pass --(base|head) /m);
	}
});
