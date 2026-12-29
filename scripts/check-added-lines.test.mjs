import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { PATTERNS, addedLines, matchingPatterns, scanDiff, unquotePath } from "./check-added-lines.mjs";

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
	host: [
		"db.co" + "rp",
		"cache.inter" + "nal:6379",
		"printer.lo" + "cal",
		"10." + "1.2.3",
		"http://192.16" + "8.0.10/",
		"172.2" + "0.0.1",
		"api.celi" + "go.net",
		"x.celi" + "go.io/path",
	],
};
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
];

test("PATTERNS fail on a token, a machine path and a host, and only warn on an e-mail and a hex id", () => {
	assert.deepEqual(
		PATTERNS.map((p) => [p.name, p.fails]),
		[
			["token", true],
			["machine-path", true],
			["host", true],
			["email", false],
			["hex-id", false],
		],
	);
});

test("matchingPatterns names the one pattern each bad shape matches, and none for placeholders and public text", () => {
	for (const [name, shapes] of Object.entries({ ...FAILING, ...WARNING })) {
		for (const shape of shapes) assert.deepEqual(matchingPatterns(`text ${shape} text`), [name], shape);
	}
	for (const text of CLEAN) assert.deepEqual(matchingPatterns(text), [], text);
	assert.deepEqual(matchingPatterns(`${FAILING.host[0]} ${WARNING.email[0]}`), ["host", "email"]);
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
			{ file: "x.md", line: 2, pattern: "token" },
			{ file: "x.md", line: 3, pattern: "email" },
			{ file: "x.md", line: 3, pattern: "hex-id" },
		],
	});
});

/**
 * A repository holding a copy of the script: a base commit with `before` (path → text), then a head
 * commit that applies `after` (path → text, or null to delete). Returns its path.
 */
function repoWithChange(before, after) {
	const dir = mkdtempSync(join(tmpdir(), "check-added-lines-test-"));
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
	assert.match(r.stdout, /^check-added-lines: [0-9a-f]{12}\.\.\.[0-9a-f]{12}\nadded=1 token=0 machine-path=0 host=0 email=0 hex-id=0\n$/);
});

test("the script exits 1 on a token, a machine path or a host, warns on an e-mail and a hex id, and never prints the text", () => {
	const lines = ["ok", FAILING.token[0], FAILING["machine-path"][0], FAILING.host[0], WARNING.email[0], WARNING["hex-id"][0]];
	const r = runOnChange({ "skills/a/SKILL.md": "ok\n" }, { "skills/a/SKILL.md": `${lines.join("\n")}\n` });
	assert.equal(r.status, 1);
	assert.match(r.stderr, /^FAIL token skills\/a\/SKILL\.md:2$/m);
	assert.match(r.stderr, /^FAIL machine-path skills\/a\/SKILL\.md:3$/m);
	assert.match(r.stderr, /^FAIL host skills\/a\/SKILL\.md:4$/m);
	assert.match(r.stdout, /^WARN email skills\/a\/SKILL\.md:5$/m);
	assert.match(r.stdout, /^WARN hex-id skills\/a\/SKILL\.md:6$/m);
	assert.match(r.stderr, /^added=5 token=1 machine-path=1 host=1 email=1 hex-id=1$/m);
	assert.match(r.stdout, /^::error file=skills\/a\/SKILL\.md,line=2,title=Added-line scan \(token\)::This added line looks like a credential/m);
	assert.match(r.stdout, /^::warning file=skills\/a\/SKILL\.md,line=6,title=Added-line scan \(hex-id\)::/m);
	for (const text of lines.slice(1)) assert.ok(!`${r.stdout}${r.stderr}`.includes(text), "a matched value was printed");
});

test("the script exits 0 when the change only warns", () => {
	const r = runOnChange({ "a.md": "x\n" }, { "a.md": `x\n${WARNING.email[0]}\n` });
	assert.equal(r.status, 0, r.stderr);
	assert.match(r.stdout, /^WARN email a\.md:2$/m);
	assert.match(r.stdout, /^::warning file=a\.md,line=2,/m);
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
