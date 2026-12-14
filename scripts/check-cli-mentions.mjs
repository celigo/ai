#!/usr/bin/env node
/**
 * Check that every Celigo CLI command and `--flag` the repository names exists in the published CLI.
 *
 * The skills teach agents to run `celigo <group> <verb> --flag …`, and the CLI installs the skills
 * from this repository, so a renamed verb or a dropped flag reaches agents the moment it merges. This
 * reads every `celigo …` in code fences and inline code of the tracked `.md`, `.yml`, `.json` and `.sh`
 * files that are regular files (a symlink is not followed; `scripts/sync-map.json` excepted) and asks
 * the CLI itself, through `--help`, whether each command word and flag is one it knows:
 *  - a word counts as a command only when the CLI's `Usage: celigo …` line grows by that word, so
 *    aliases (`tp-connectors`) and hidden aliases (`users`) resolve the way the CLI resolves them;
 *  - a word where a command group needs a subcommand, and the CLI does not take, is unknown;
 *  - a flag is checked against the command's own options plus the CLI's global options;
 *  - `a|b|c` (or `a/b`) in a command position is read as alternatives, and each one is checked;
 *  - a mention whose command is a placeholder (`celigo <type> …`, `celigo ...`) is not parsed and is
 *    listed with its file and line.
 * Not checked: positional arguments, flag values, short flags, prose outside backticks and indented
 * code blocks. A word after a command that has no subcommands is taken as a positional argument.
 *
 * The CLI runs only with `--help`, with a fresh empty HOME, no token, read mode, its self-update,
 * spec refresh and skills install off, and its base URL on a closed local port, so it can neither
 * read a profile nor reach an account.
 *
 * Usage: node scripts/check-cli-mentions.mjs --cli <path to the celigo binary> [--annotate]
 * Install the published CLI package at an exact version first, for example:
 *   npm install --prefix "$RUNNER_TEMP/cli" --ignore-scripts @celigo/celigo-cli@<version>
 *   node scripts/check-cli-mentions.mjs --cli "$RUNNER_TEMP/cli/node_modules/.bin/celigo"
 * --annotate prints GitHub Actions ::error annotations, so an unknown shows on the diff at its line.
 * Prints one `UNKNOWN <file>:<line> <what>` per unknown, one `UNPARSED <file>:<line>` per placeholder
 * line, then `mentions=<n> flags=<n> unknown=<n> unparsed=<n>`. File names and messages are printed
 * with GitHub's workflow-command escaping, so a crafted file name cannot start a line of its own.
 * Exits 1 when anything is unknown, 2 on bad arguments or a CLI that does not run.
 */
import { execFile, execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const CHECKED_FILE = /\.(?:md|ya?ml|json|sh)$/;
const SKIPPED_FILES = new Set(["scripts/sync-map.json"]);
const WORD = /^[a-z][a-z0-9-]*$/;
const ALTERNATIVES = /^[a-z][a-z0-9-]*(?:[|/][a-z][a-z0-9-]*)+$/;
const PLACEHOLDER = /^(?:<[^<>]+>|\[[^[\]]*\]|\{[^{}]*\}|\$(?:[A-Za-z_]\w*|\{[A-Za-z_]\w*\})|\.\.\.|…)$/;
const UNSAFE_IN_LINE = /[%\x00-\x1f\x7f-\x9f\u2028\u2029]/g;
const OPERATORS = new Set(["|", "||", "&&", ";", "&", ">", ">>", "<", "2>", "2>&1", "&>"]);
const CLOSED_PORT_URL = "http://127.0.0.1:9";
const HELP_TIMEOUT_MS = 60_000;
const HELP_CONCURRENCY = 8;

/** Lines of a fenced block, with backslash continuations joined onto the line they start on. */
function joinContinuations(lines) {
	const joined = [];
	for (let i = 0; i < lines.length; i++) {
		const start = lines[i];
		let text = start.text;
		while (/\\\s*$/.test(text) && i + 1 < lines.length) text = `${text.replace(/\\\s*$/, " ")}${lines[++i].text}`;
		joined.push({ line: start.line, text });
	}
	return joined;
}

/** Inline code spans of one line: a run of n backticks up to the next run of exactly n. */
function inlineSpans(text) {
	const spans = [];
	const runs = [...text.matchAll(/`+/g)];
	for (let i = 0; i < runs.length; i++) {
		const close = runs.findIndex((r, j) => j > i && r[0].length === runs[i][0].length);
		if (close === -1) continue;
		const from = runs[i].index + runs[i][0].length;
		spans.push(text.slice(from, runs[close].index).replaceAll("\\|", "|"));
		i = close;
	}
	return spans;
}

/** The code in a file as `{ line, text }`: every line of a `.sh` file, else fenced lines and inline code. */
export function codeFragments(path, text) {
	const lines = text.split("\n").map((t, i) => ({ line: i + 1, text: t }));
	if (path.endsWith(".sh")) return joinContinuations(lines);
	const fragments = [];
	let fence = null;
	let block = [];
	for (const entry of lines) {
		const marker = /^\s*(`{3,}|~{3,})/.exec(entry.text);
		if (fence) {
			if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length) {
				fragments.push(...joinContinuations(block));
				fence = null;
				block = [];
			} else {
				block.push(entry);
			}
		} else if (marker) {
			fence = marker[1];
		} else {
			for (const span of inlineSpans(entry.text)) fragments.push({ line: entry.line, text: span });
		}
	}
	return fragments.concat(joinContinuations(block));
}

/** Shell-like words of a fragment: quotes kept whole (`quoted` set), split on unquoted whitespace. */
function tokenize(text) {
	const tokens = [];
	let current = null;
	let quote = null;
	for (const ch of text) {
		if (quote) {
			if (ch === quote) quote = null;
			else current.text += ch;
		} else if (ch === "'" || ch === '"') {
			current ??= { text: "", quoted: false };
			current.quoted = true;
			quote = ch;
		} else if (/\s/.test(ch)) {
			if (current) tokens.push(current);
			current = null;
		} else {
			current ??= { text: "", quoted: false };
			current.text += ch;
		}
	}
	if (current) tokens.push(current);
	return tokens;
}

const isCeligo = (token) => !token.quoted && /^(?:\S*\$\(|\()?celigo$/.test(token.text);
const endsMention = (token) => !token.quoted && (OPERATORS.has(token.text) || /^(?:#|[0-9]?>)/.test(token.text));

/**
 * Every `celigo …` in one code fragment, as the words that follow it, cut at a pipe, `&&`, `;`, a
 * redirection, a comment or the next `celigo`. A trailing unquoted `)` or `;` ends the mention too.
 */
export function mentionsIn(text) {
	const mentions = [];
	let current = null;
	for (const token of tokenize(text)) {
		if (isCeligo(token)) {
			current = [];
			mentions.push(current);
			continue;
		}
		if (!current || (!token.quoted && token.text === "\\")) continue;
		if (endsMention(token)) {
			current = null;
			continue;
		}
		const end = !token.quoted && /[;)]$/.test(token.text);
		const word = end ? { ...token, text: token.text.replace(/[;)]+$/, "") } : token;
		if (word.text) current.push(word);
		if (end) current = null;
	}
	return mentions;
}

/** What one `--help` text says: the command path, its long options (and whether each takes a value), subcommands. */
export function parseHelp(text) {
	const usage = /^Usage: celigo((?: [a-z][a-z0-9-]*(?:\|[a-z][a-z0-9-]*)*)*)/m.exec(text);
	if (!usage) return null;
	const path = usage[1].trim() ? usage[1].trim().split(" ").map((segment) => segment.split("|")[0]) : [];
	const options = new Map();
	const subcommands = [];
	let section = null;
	for (const line of text.split("\n")) {
		if (/^\S/.test(line)) section = line.trim();
		else if (section === "Options:") {
			const column = /^ {2}(-\S.*?)(?: {2,}|$)/.exec(line);
			if (!column) continue;
			const takesValue = /[<[]/.test(column[1]);
			for (const [name] of column[1].matchAll(/--[A-Za-z0-9][\w-]*/g)) options.set(name, takesValue);
		} else if (section === "Commands:") {
			const entry = /^ {2}([a-z][a-z0-9-]*)/.exec(line);
			if (entry && entry[1] !== "help") subcommands.push(entry[1]);
		}
	}
	return { path, options, hasSubcommands: subcommands.length > 0 };
}

const isFlag = (token) => !token.quoted && /^--[A-Za-z0-9]/.test(token.text);
const flagName = (token) => token.text.split("=")[0];
const commandText = (path) => ["celigo", ...path].join(" ");

/**
 * Check every mention against the CLI. `help(path)` resolves to the `--help` text of `celigo <path>`
 * (null when the CLI refuses it); `mentions` are `{ file, line, words }`. Returns the counts, each
 * unknown as `{ file, line, what }` and each placeholder line as `{ file, line }`.
 */
export async function checkMentions(mentions, help) {
	const cache = new Map();
	const describe = (path) => {
		const key = path.join(" ");
		if (!cache.has(key)) cache.set(key, help(path).then((text) => (text == null ? null : parseHelp(text))));
		return cache.get(key);
	};
	const root = await describe([]);
	if (!root) throw new Error("the CLI's own --help did not print a `Usage: celigo` line");

	const result = { mentions: 0, flags: 0, unknown: [], unparsed: [] };
	const unparsedLines = new Set();
	const unknown = (mention, what) => result.unknown.push({ file: mention.file, line: mention.line, what });
	const unparsed = (mention) => {
		const key = `${mention.file}:${mention.line}`;
		if (!unparsedLines.has(key)) result.unparsed.push({ file: mention.file, line: mention.line });
		unparsedLines.add(key);
	};

	const checkFlags = (mention, command, tokens) => {
		for (const token of tokens) {
			if (!token.quoted && token.text === "--") return;
			if (!isFlag(token)) continue;
			result.flags++;
			const name = flagName(token);
			if (!command.options.has(name) && !root.options.has(name)) {
				unknown(mention, `${commandText(command.path)} ${name}: not an option of this command or a global option`);
			}
		}
	};

	const walk = async (mention, command, tokens, at) => {
		const token = tokens[at];
		if (!command.hasSubcommands || !token || isFlag(token)) {
			if (command.path.length > 0) result.mentions++;
			checkFlags(mention, command, tokens.slice(at));
			return;
		}
		if (!token.quoted && PLACEHOLDER.test(token.text)) {
			unparsed(mention);
			return;
		}
		const choices = !token.quoted && ALTERNATIVES.test(token.text) ? token.text.split(/[|/]/) : [token.text];
		await Promise.all(
			choices.map(async (word) => {
				const child = WORD.test(word) && !token.quoted ? await describe([...command.path, word]) : null;
				if (child && child.path.length === command.path.length + 1) return walk(mention, child, tokens, at + 1);
				result.mentions++;
				unknown(mention, `${commandText(command.path)} ${word}: no such command`);
			}),
		);
	};

	await Promise.all(
		mentions.map(async (mention) => {
			const tokens = mention.words;
			let at = 0;
			while (tokens[at] && isFlag(tokens[at])) {
				const takesValue = root.options.get(flagName(tokens[at]));
				at += takesValue && !tokens[at].text.includes("=") ? 2 : 1;
			}
			if (at === 0 && tokens.length === 0) return;
			checkFlags(mention, root, tokens.slice(0, at));
			if (at < tokens.length) await walk(mention, root, tokens, at);
		}),
	);
	const order = (a, b) => a.file.localeCompare(b.file) || a.line - b.line || (a.what ?? "").localeCompare(b.what ?? "");
	result.unknown.sort(order);
	result.unparsed.sort(order);
	return result;
}

/** Every mention in the given files (`path → text`), as `{ file, line, words }`. */
export function collectMentions(files) {
	const mentions = [];
	for (const [file, text] of files) {
		if (!CHECKED_FILE.test(file) || SKIPPED_FILES.has(file)) continue;
		for (const fragment of codeFragments(file, text)) {
			for (const words of mentionsIn(fragment.text)) mentions.push({ file, line: fragment.line, words });
		}
	}
	return mentions;
}

/** Run `node <cli> …args` with no credential, no profile and no reachable API; resolves `{ code, stdout, stderr }`. */
export function cliRunner(cli, home) {
	const env = {
		PATH: process.env.PATH ?? "",
		HOME: home,
		USERPROFILE: home,
		CELIGO_NO_UPDATE: "1",
		CELIGO_NO_SPEC_UPDATE: "1",
		CELIGO_NO_SKILLS_INSTALL: "1",
		CELIGO_MODE: "read",
		CELIGO_BASE_URL: CLOSED_PORT_URL,
		HTTP_PROXY: CLOSED_PORT_URL,
		HTTPS_PROXY: CLOSED_PORT_URL,
		http_proxy: CLOSED_PORT_URL,
		https_proxy: CLOSED_PORT_URL,
		CI: "true",
		NO_COLOR: "1",
	};
	const options = { env, encoding: "utf8", timeout: HELP_TIMEOUT_MS, maxBuffer: 1 << 24 };
	return (args) =>
		new Promise((resolve) => {
			execFile(process.execPath, [cli, ...args], options, (error, stdout, stderr) => {
				resolve({ code: error ? (error.code ?? 1) : 0, stdout, stderr });
			});
		});
}

/** `run` limited to `limit` calls at a time. */
function limited(run, limit) {
	let active = 0;
	const waiting = [];
	const next = () => {
		if (active >= limit || waiting.length === 0) return;
		active++;
		const { args, resolve } = waiting.shift();
		run(args)
			.then(resolve)
			.finally(() => {
				active--;
				next();
			});
	};
	return (args) =>
		new Promise((resolve) => {
			waiting.push({ args, resolve });
			next();
		});
}

/** Tracked checked files that are regular files, as `path → text`; a symlink may point outside the checkout. */
function trackedFiles(repoRoot) {
	const names = execFileSync("git", ["-C", repoRoot, "ls-files", "-z"], { encoding: "utf8" }).split("\0").filter(Boolean);
	const regular = names.filter((name) => CHECKED_FILE.test(name) && lstatSync(join(repoRoot, name)).isFile());
	return new Map(regular.map((name) => [name, readFileSync(join(repoRoot, name), "utf8")]));
}

async function checkWithCli(cli, home, repoRoot) {
	const run = cliRunner(cli, home);
	const version = await run(["--version"]);
	if (version.code !== 0) {
		throw new Error(`the CLI did not run (exit ${version.code}): ${version.stderr.trim().split("\n")[0]}`);
	}
	console.log(`check-cli-mentions: celigo ${escapeData(version.stdout.trim())}`);
	const help = limited((path) => run([...path, "--help"]).then((r) => (r.code === 0 ? r.stdout : null)), HELP_CONCURRENCY);
	return checkMentions(collectMentions(trackedFiles(repoRoot)), help);
}

/** GitHub's workflow-command data escaping (`%`, CR, LF), widened to every control and line-separator character. */
const escapeData = (text) => String(text).replace(UNSAFE_IN_LINE, (ch) => encodeURIComponent(ch));
const escapeProperty = (text) => escapeData(text).replaceAll(":", "%3A").replaceAll(",", "%2C");

function printResult(result, annotate) {
	for (const u of result.unknown) {
		console.error(`UNKNOWN ${escapeData(u.file)}:${u.line} ${escapeData(u.what)}`);
		if (annotate) console.log(`::error file=${escapeProperty(u.file)},line=${u.line}::${escapeData(u.what)}`);
	}
	for (const u of result.unparsed) console.log(`UNPARSED ${escapeData(u.file)}:${u.line}`);
	const summary = `mentions=${result.mentions} flags=${result.flags} unknown=${result.unknown.length} unparsed=${result.unparsed.length}`;
	if (result.unknown.length === 0) console.log(summary);
	else console.error(summary);
}

async function main() {
	const args = process.argv.slice(2);
	const at = args.indexOf("--cli");
	const cli = at === -1 ? undefined : args[at + 1];
	if (!cli || !existsSync(cli)) {
		console.error("Pass --cli <path to the celigo binary of the published CLI package>.");
		process.exit(2);
	}
	const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
	const home = mkdtempSync(join(tmpdir(), "check-cli-mentions-"));
	let result;
	try {
		result = await checkWithCli(cli, home, repoRoot);
	} catch (err) {
		console.error(`check-cli-mentions: ${escapeData(err.message)}`);
		process.exitCode = 2;
		return;
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
	printResult(result, args.includes("--annotate"));
	if (result.unknown.length > 0) {
		console.error("\nEach UNKNOWN names a command or flag the published CLI does not have: fix the text, or the CLI pin.");
		process.exit(1);
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
