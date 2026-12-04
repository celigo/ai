import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkMentions, cliRunner, codeFragments, collectMentions, mentionsIn, parseHelp } from "./check-cli-mentions.mjs";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "check-cli-mentions.mjs");

const group = (path, commands, options = []) =>
	[
		`Usage: celigo ${path} [options] [command]`,
		"",
		"A group.",
		"",
		"Options:",
		...options,
		"  -h, --help        display help for command",
		"",
		"Commands:",
		...commands.map((c) => `  ${c}  Does a thing,`),
		"  help [command]    display help for command",
		"",
	].join("\n");
const leaf = (path, options = []) =>
	[`Usage: celigo ${path} [options] <id>`, "", "A command.", "", "Options:", ...options, "  -h, --help  display help for command", ""].join(
		"\n",
	);

// What `celigo <words> --help` prints in a small CLI: aliases and the hidden `people` resolve to their
// command's own usage; an unknown word prints its parent's help with exit 0, as the CLI does.
const HELP = {
	"": group("", ["flows", "trading-partner-connectors|tp-connectors", "workspace-users", "metadata"], [
		"  --profile <name>  Profile to use.",
		"  --verbose         Show HTTP requests.",
		"  --jq <expr>       Transform the output.",
	]).replace("Usage: celigo  [options]", "Usage: celigo [options]"),
	flows: group("flows", ["list [options]", "get <id>", "run <id>"]),
	"flows list": leaf("flows list", ["  --limit <n>   Rows.", "  --all         Every page,", "                wrapped onto a second line --not-an-option."]),
	"flows get": leaf("flows get"),
	"flows run": leaf("flows run", ["  --wait  Wait for the job."]),
	"trading-partner-connectors": group("trading-partner-connectors|tp-connectors", ["list [options]"]),
	"trading-partner-connectors list": leaf("trading-partner-connectors list", ["  --distinct  Distinct names."]),
	"workspace-users": group("workspace-users", ["list"]),
	"workspace-users list": leaf("workspace-users list"),
	metadata: group("metadata", ["types <id>", "fields <id>"]),
	"metadata types": leaf("metadata types"),
	"metadata fields": leaf("metadata fields"),
};
const ALIASES = { "tp-connectors": "trading-partner-connectors", people: "workspace-users" };

function fakeHelpText(path) {
	const words = path.map((word, i) => (i === 0 ? (ALIASES[word] ?? word) : word));
	while (!Object.hasOwn(HELP, words.join(" "))) words.pop();
	return HELP[words.join(" ")];
}
const fakeHelp = (path) => Promise.resolve(fakeHelpText(path));

const check = (markdown) => checkMentions(collectMentions(new Map([["skills/a/SKILL.md", markdown]])), fakeHelp);

test("codeFragments reads fenced lines, inline code and whole .sh files, joining continuations onto their first line", () => {
	const md = [
		"Run `celigo flows list` or ``celigo flows get `x` ``.",
		"| a | `celigo flows list --limit 1 \\| jq` |",
		"~~~~bash",
		"celigo flows run abc \\",
		"  --wait",
		"~~~",
		"still fenced",
		"~~~~",
		"```",
		"unclosed",
	].join("\n");
	assert.deepEqual(codeFragments("x.md", md), [
		{ line: 1, text: "celigo flows list" },
		{ line: 1, text: "celigo flows get `x` " },
		{ line: 2, text: "celigo flows list --limit 1 | jq" },
		{ line: 4, text: "celigo flows run abc    --wait" },
		{ line: 6, text: "~~~" },
		{ line: 7, text: "still fenced" },
		{ line: 10, text: "unclosed" },
	]);
	assert.deepEqual(codeFragments("x.sh", "a \\\nb\nc"), [
		{ line: 1, text: "a  b" },
		{ line: 3, text: "c" },
	]);
});

test("mentionsIn cuts a mention at an operator, a comment, a redirection or the next celigo, and keeps quotes whole", () => {
	const words = (text) => mentionsIn(text).map((m) => m.map((t) => t.text).join(" "));
	assert.deepEqual(words("celigo flows list --limit 5 | jq '.[]' && celigo flows get x"), ["flows list --limit 5", "flows get x"]);
	assert.deepEqual(words("celigo --jq '.[] | ._id' flows list # then celigo flows run"), ["--jq .[] | ._id flows list", "flows run"]);
	assert.deepEqual(words("ID=$(celigo flows get x --jq ._id); echo $ID"), ["flows get x --jq ._id"]);
	assert.deepEqual(words("CELIGO_PROFILE=p celigo flows list 2>/dev/null > out.json"), ["flows list"]);
	assert.deepEqual(words("see celigo-like names, celigo/ai, celigo://x or @celigo/x"), []);
	assert.equal(mentionsIn("celigo x '--not-a-flag'")[0][1].quoted, true);
});

test("parseHelp reads the canonical path, each long option and whether it takes a value, and the subcommands", () => {
	const root = parseHelp(HELP[""]);
	assert.deepEqual(root.path, []);
	assert.deepEqual([...root.options], [["--profile", true], ["--verbose", false], ["--jq", true], ["--help", false]]);
	assert.equal(root.hasSubcommands, true);
	assert.deepEqual(parseHelp(HELP["trading-partner-connectors"]).path, ["trading-partner-connectors"]);
	const list = parseHelp(HELP["flows list"]);
	assert.deepEqual(list.path, ["flows", "list"]);
	assert.deepEqual([...list.options.keys()], ["--limit", "--all", "--help"]);
	assert.equal(list.hasSubcommands, false);
	assert.equal(parseHelp("error: unknown command 'x'"), null);
});

test("checkMentions passes commands, aliases, hidden aliases, global options and positionals the CLI knows", async () => {
	const result = await check(
		[
			"`celigo flows list --limit=5 --all` and `celigo --profile p --verbose flows get abc123 --help`",
			"`celigo tp-connectors list --distinct`, `celigo people list`, `celigo flows`",
			"`celigo flows run abc --wait --verbose -- --anything` and `celigo flows get x --jq '--x'`",
		].join("\n"),
	);
	assert.deepEqual(result, { mentions: 7, flags: 9, unknown: [], unparsed: [] });
});

test("checkMentions reports an unknown group, verb and flag at their file and line", async () => {
	const result = await check(["`celigo flow list`", "", "```", "celigo flows lsit", "celigo flows list --limt 5", "celigo flows 5f0c", "```"].join("\n"));
	assert.deepEqual(result.unknown, [
		{ file: "skills/a/SKILL.md", line: 1, what: "celigo flow: no such command" },
		{ file: "skills/a/SKILL.md", line: 4, what: "celigo flows lsit: no such command" },
		{ file: "skills/a/SKILL.md", line: 5, what: "celigo flows list --limt: not an option of this command or a global option" },
		{ file: "skills/a/SKILL.md", line: 6, what: "celigo flows 5f0c: no such command" },
	]);
});

test("checkMentions checks each alternative of a|b|c and a/b, and lists placeholder lines once as not parsed", async () => {
	const result = await check(
		[
			"`celigo flows list|get|start` and `celigo metadata types/fields <id>`",
			"`celigo <type> list|get` and `celigo ... --all`, `celigo flows <verb> --limit 1`",
		].join("\n"),
	);
	assert.deepEqual(result.unknown, [{ file: "skills/a/SKILL.md", line: 1, what: "celigo flows start: no such command" }]);
	assert.deepEqual(result.unparsed, [{ file: "skills/a/SKILL.md", line: 2 }]);
	assert.equal(result.mentions, 5);
});

test("checkMentions takes only a whole word as a placeholder, so a typo glued to a redirection is unknown", async () => {
	const result = await check(
		["`celigo flows lsit>out.json`", "`celigo flows list>out.json --bogus`", "`celigo $GROUP list`, `celigo ${GROUP}`, `celigo [group]`, `celigo {group}`"].join(
			"\n",
		),
	);
	assert.deepEqual(result.unknown, [
		{ file: "skills/a/SKILL.md", line: 1, what: "celigo flows lsit>out.json: no such command" },
		{ file: "skills/a/SKILL.md", line: 2, what: "celigo flows list>out.json: no such command" },
	]);
	assert.deepEqual(result.unparsed, [{ file: "skills/a/SKILL.md", line: 3 }]);
});

test("collectMentions reads .md, .yml, .json and .sh files and skips the sync map", () => {
	const files = new Map([
		["README.md", "`celigo flows list`"],
		["a.yml", "description: Run `celigo flows get x`."],
		["b.json", '{"hint": "`celigo flows run x`"}'],
		["c.sh", "celigo flows list --all"],
		["d.mjs", "// `celigo flows list`"],
		["scripts/sync-map.json", '{"x": "`celigo flows list`"}'],
	]);
	assert.deepEqual(
		collectMentions(files).map((m) => m.file),
		["README.md", "a.yml", "b.json", "c.sh"],
	);
});

test("cliRunner gives the CLI a fresh HOME, read mode and a closed base URL, and none of the caller's variables", async () => {
	const dir = mkdtempSync(join(tmpdir(), "check-cli-mentions-test-"));
	try {
		const cli = join(dir, "cli.mjs");
		writeFileSync(
			cli,
			[
				'import { readdirSync } from "node:fs";',
				"const e = process.env;",
				"console.log(JSON.stringify({ args: process.argv.slice(2), home: e.HOME, homeEntries: readdirSync(e.HOME).length,",
				"  mode: e.CELIGO_MODE, baseUrl: e.CELIGO_BASE_URL, noUpdate: e.CELIGO_NO_UPDATE, noSpecUpdate: e.CELIGO_NO_SPEC_UPDATE,",
				"  noSkillsInstall: e.CELIGO_NO_SKILLS_INSTALL, probe: e.CHECK_CLI_MENTIONS_PROBE ?? null }));",
			].join("\n"),
		);
		const home = join(dir, "home");
		mkdirSync(home);
		process.env.CHECK_CLI_MENTIONS_PROBE = "inherited";
		const run = await cliRunner(cli, home)(["flows", "--help"]);
		delete process.env.CHECK_CLI_MENTIONS_PROBE;
		assert.equal(run.code, 0);
		assert.deepEqual(JSON.parse(run.stdout), {
			args: ["flows", "--help"],
			home,
			homeEntries: 0,
			mode: "read",
			baseUrl: "http://127.0.0.1:9",
			noUpdate: "1",
			noSpecUpdate: "1",
			noSkillsInstall: "1",
			probe: null,
		});
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

/**
 * A repository holding a copy of the script, one README and a fake CLI that answers from HELP.
 * `addFiles(dir)` may write more files into it and returns their names, to be tracked too.
 */
function fakeRepo(readme, addFiles = () => []) {
	const dir = mkdtempSync(join(tmpdir(), "check-cli-mentions-test-"));
	mkdirSync(join(dir, "scripts"));
	copyFileSync(SCRIPT, join(dir, "scripts", "check-cli-mentions.mjs"));
	writeFileSync(join(dir, "README.md"), readme);
	const extra = addFiles(dir);
	const cli = join(dir, "fake-cli.mjs");
	writeFileSync(
		cli,
		[
			`const HELP = ${JSON.stringify(HELP)};`,
			`const ALIASES = ${JSON.stringify(ALIASES)};`,
			`${fakeHelpText.toString()}`,
			"const args = process.argv.slice(2);",
			'if (args[0] === "--version") { console.log("0.0.0-test"); process.exit(0); }',
			'console.log(fakeHelpText(args.filter((a) => a !== "--help")));',
		].join("\n"),
	);
	execFileSync("git", ["init", "-q"], { cwd: dir });
	execFileSync("git", ["add", "README.md", "scripts", ...extra], { cwd: dir });
	return { dir, cli };
}

/** Run the script with its own TMPDIR; `tmpLeft` counts what it left there (its scratch HOME must go). */
function runScript(script, cli, dir, extraArgs = []) {
	const tmp = join(dir, "tmp");
	mkdirSync(tmp);
	const r = spawnSync(process.execPath, [script, "--cli", cli, ...extraArgs], {
		encoding: "utf8",
		env: { ...process.env, TMPDIR: tmp, TMP: tmp, TEMP: tmp },
	});
	return { ...r, tmpLeft: readdirSync(tmp).length };
}

function runOnReadme(readme, extraArgs = [], addFiles = undefined) {
	const { dir, cli } = fakeRepo(readme, addFiles);
	try {
		return runScript(join(dir, "scripts", "check-cli-mentions.mjs"), cli, dir, extraArgs);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

test("the script exits 0 on a clean tree, prints its summary and removes its scratch HOME", () => {
	const r = runOnReadme("`celigo flows list --all`, `celigo <type> get`\n");
	assert.equal(r.status, 0, r.stderr);
	assert.equal(r.stdout, "check-cli-mentions: celigo 0.0.0-test\nUNPARSED README.md:1\nmentions=1 flags=1 unknown=0 unparsed=1\n");
	assert.equal(r.tmpLeft, 0);
});

test("the script exits 1 on an unknown, with an annotation when asked", () => {
	const r = runOnReadme("ok `celigo flows list`\n\nbad `celigo flows list --everything`\n", ["--annotate"]);
	assert.equal(r.status, 1);
	assert.match(r.stderr, /^UNKNOWN README\.md:3 celigo flows list --everything: not an option/m);
	assert.match(r.stderr, /^mentions=2 flags=1 unknown=1 unparsed=0$/m);
	assert.match(r.stdout, /^::error file=README\.md,line=3::celigo flows list --everything: not an option/m);
	assert.equal(r.tmpLeft, 0);
});

test("the script does not follow a tracked symlink that points outside the repository", () => {
	const outside = mkdtempSync(join(tmpdir(), "check-cli-mentions-outside-"));
	try {
		const target = join(outside, "outside.md");
		writeFileSync(target, "`celigo outsidesentinel`\n");
		const r = runOnReadme("`celigo flows list`\n", ["--annotate"], (dir) => {
			symlinkSync(target, join(dir, "S.md"));
			return ["S.md"];
		});
		assert.equal(r.status, 0, r.stderr);
		assert.doesNotMatch(r.stdout + r.stderr, /outsidesentinel/);
		assert.match(r.stdout, /^mentions=1 flags=0 unknown=0 unparsed=0$/m);
	} finally {
		rmSync(outside, { recursive: true, force: true });
	}
});

test("the script escapes a file name with a newline or carriage return, so no output line starts a workflow command", () => {
	const name = "a\n::warning::INJECTED\r::notice::CR\n.md";
	const addFiles = (dir) => {
		writeFileSync(join(dir, name), "`celigo flowz`\n");
		return [name];
	};
	const runnerLines = (r) => `${r.stdout}${r.stderr}`.split(/\r\n|\r|\n/);
	const plain = runOnReadme("`celigo flows list`\n", [], addFiles);
	assert.equal(plain.status, 1);
	assert.deepEqual(runnerLines(plain).filter((line) => line.startsWith("::")), []);
	assert.match(plain.stderr, /^UNKNOWN a%0A::warning::INJECTED%0D::notice::CR%0A\.md:1 celigo flowz: no such command$/m);
	const annotated = runOnReadme("`celigo flows list`\n", ["--annotate"], addFiles);
	assert.equal(annotated.status, 1);
	assert.deepEqual(
		runnerLines(annotated).filter((line) => line.startsWith("::")),
		["::error file=a%0A%3A%3Awarning%3A%3AINJECTED%0D%3A%3Anotice%3A%3ACR%0A.md,line=1::celigo flowz: no such command"],
	);
});

test("the script exits 2 without a CLI, or with one that does not run", () => {
	assert.equal(spawnSync(process.execPath, [SCRIPT], { encoding: "utf8" }).status, 2);
	const dir = mkdtempSync(join(tmpdir(), "check-cli-mentions-test-"));
	try {
		const broken = join(dir, "broken.mjs");
		writeFileSync(broken, "process.exit(3);\n");
		const r = runScript(SCRIPT, broken, dir);
		assert.equal(r.status, 2);
		assert.match(r.stderr, /the CLI did not run \(exit 3\)/);
		assert.equal(r.tmpLeft, 0);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
