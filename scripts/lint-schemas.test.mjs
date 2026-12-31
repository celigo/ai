import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	commentLines,
	lintLines,
	lintText,
	PUBLIC_AGENT_NAMES,
	PUBLIC_VENDOR_KEYS,
	unresolvedHashLines,
} from "./lint-schemas.mjs";

test("lintText passes a clean schema with a placeholder credential", () => {
	assert.deepEqual(lintText('Creds:\n  type: object\n  examples: ["<access-key-id>"]\n'), []);
});

test("lintText flags x-internal and x-celigo-canon, escaped spellings included", () => {
	assert.deepEqual(lintText("A:\n  x-internal: true\n"), ["mentions x-internal — the public bundles strip nodes flagged with it"]);
	assert.deepEqual(lintText('A:\n  kind: { "x\\u002Dceligo-canon": { decision: open } }\n'), [
		"mentions x-celigo-canon — the public bundles strip these validation-decision records",
	]);
});

test("lintText flags an x-celigo-* key the skills don't ship, escaped spellings included", () => {
	const name = "mentions an x-celigo-* key the skills don't ship — the sync strips all but PUBLIC_VENDOR_KEYS";
	assert.deepEqual(lintText("A:\n  x-celigo-hints:\n    - handlebars\n"), [name]);
	assert.deepEqual(lintText('A:\n  kind: { "x\\u002Dceligo-hints": [sql] }\n'), [name]);
	assert.deepEqual(lintText("A:\n  x-celigo-ai-guidance-v2: text\n"), [name]);
	assert.deepEqual(lintText("A:\n  x-celigo-agents:\n    - sql\n"), [name]);
});

test("lintText passes the vendor keys the skills ship", () => {
	for (const key of PUBLIC_VENDOR_KEYS) assert.deepEqual(lintText(`A:\n  ${key}: kept\n`), [], key);
	assert.deepEqual(lintText("A:\n  description: Strip every x-celigo-* key but the public ones.\n"), []);
});

test("lintText passes x-celigo-agent with every capability tag in use", () => {
	const tags = ["handlebars", "sql", "graphql", "filter", "mapping", "transform", "script", "lookup", "async_helper", "settings_form", "file_definition_rules"];
	assert.deepEqual(lintText(`A:\n  x-celigo-agent:\n${tags.map((tag) => `    - ${tag}\n`).join("")}`), []);
});

test("lintText flags text written for internal authoring tooling", () => {
	for (const name of ["WidgetsAgent", "ReportBuilderAgent", "widgetAgentState", "_widgetAgent"]) {
		assert.deepEqual(
			lintText(`A:\n  description: The ${name} writes both copies on every save.\n`),
			["internal tooling text: a name with an Agent part that isn't in PUBLIC_AGENT_NAMES"],
			name,
		);
	}
	assert.deepEqual(lintText("A:\n  description: Emit a ``$agent: widget`` marker at this field.\n"), [
		"internal tooling text: a $agent generator marker",
	]);
	for (const ref of [":mod:`acme.widgets`", ":func:`build_widget`", "acme_kit/widgets/builder.py", "acme_kit.utils.text_tools"]) {
		assert.deepEqual(lintText(`A:\n  description: see ${ref}\n`), ["internal tooling text: a Python module reference"], ref);
	}
});

test("lintText passes ordinary agent vocabulary, the public Agent names and record paths", () => {
	const text = [
		"An AI agent step; a Celigo Agent; the Agent tab; $agentId; _agentId; Phase 2",
		"settings.ai_agents.enabled; previous_page.full_response.next_page; dfs.core.windows.net; python",
		...PUBLIC_AGENT_NAMES,
	].join("; ");
	assert.deepEqual(lintText(`A:\n  description: ${text}\n`), []);
});

test("commentLines gives each line holding a YAML comment once, and none for a # in text", () => {
	const text = [
		"# header",
		"A:",
		"  type: object # note",
		"  description: |",
		"    # a heading",
		'  examples: ["a # b", "C#"]',
		"",
	].join("\n");
	assert.deepEqual(commentLines(text), [1, 3]);
	assert.deepEqual(commentLines("A:\n  url: http://x/#frag\n"), []);
});

test("unresolvedHashLines gives each line with a # the outline can't place as a comment or as text", () => {
	assert.deepEqual(unresolvedHashLines("A:\n  type: object\n  examples: ['#a', \"#b\"]\n"), []);
	assert.deepEqual(unresolvedHashLines("A:\n  ? key # note\n  : v\n  b: '#x'\n"), [2, 4]);
});

/** Run lint-schemas.mjs over a tree of `files`, beside a sync-map.json of `map`. */
function lintTree(files, map) {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "lint-schemas-")));
	try {
		mkdirSync(join(dir, "scripts"));
		for (const script of ["lint-schemas.mjs", "yaml-blocks.mjs"]) {
			copyFileSync(fileURLToPath(new URL(script, import.meta.url)), join(dir, "scripts", script));
		}
		writeFileSync(join(dir, "scripts", "sync-map.json"), JSON.stringify(map));
		for (const [path, text] of Object.entries(files)) {
			mkdirSync(dirname(join(dir, path)), { recursive: true });
			writeFileSync(join(dir, path), text);
		}
		return spawnSync(process.execPath, [join(dir, "scripts", "lint-schemas.mjs")], { cwd: dir, encoding: "utf8" });
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

test("the lint fails on a comment or an unplaced # in a synced file, and passes one in an editorial file", () => {
	const SCHEMAS = "skills/exp/references/schemas";
	const map = {
		synced: { [`${SCHEMAS}/commented.yml`]: "specs/v1/export/components/schemas/commented.yml" },
		referenced: { [`${SCHEMAS}/hashed.yml`]: "specs/v1/export/components/schemas/hashed.yml" },
		editorial: { [`${SCHEMAS}/notes.yml`]: { reason: "hand-written" } },
	};
	const files = {
		[`${SCHEMAS}/commented.yml`]: "A:\n  type: object # note\n",
		[`${SCHEMAS}/hashed.yml`]: "B:\n  ? key\n  : '#x'\n",
		[`${SCHEMAS}/notes.yml`]: "# hand-written\nC:\n  type: string\n",
	};
	const run = lintTree(files, map);
	assert.equal(run.status, 1);
	assert.deepEqual(run.stderr.split("\n").filter((line) => /^(COMMENT|HASH|LEAK) /.test(line)), [
		`COMMENT ${SCHEMAS}/commented.yml: 1 YAML comment line(s), first at line 2`,
		`HASH ${SCHEMAS}/hashed.yml: 1 line(s) with a # that may start a YAML comment, first at line 3`,
	]);
	const clean = lintTree({ ...files, [`${SCHEMAS}/commented.yml`]: "A:\n  type: object\n", [`${SCHEMAS}/hashed.yml`]: "B:\n  type: string\n" }, map);
	assert.equal(clean.status, 0, clean.stderr);
	assert.match(clean.stdout, /lint-schemas: 3 file\(s\) clean/);
});

test("every copy quarantined for failing this lint still fails it", () => {
	const { quarantined = {} } = JSON.parse(readFileSync(new URL("sync-map.json", import.meta.url), "utf8"));
	for (const [file, { reason }] of Object.entries(quarantined)) {
		if (!reason.includes("lint-schemas.mjs")) continue;
		const text = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
		assert.notDeepEqual(lintText(text), [], `${file} lints clean: lift its quarantine and re-sync`);
	}
});

test("lintText flags issue-tracker keys in prose and comments, not quoted example ids", () => {
	for (const text of ["every child `Inactive` (ABC-123456).", "# util (XYZ-20987) — until then", "branch DEV-QA-12345"]) {
		assert.deepEqual(lintText(`A:\n  description: ${text}\n`), ["issue-tracker key outside quotes"], text);
	}
	const examples = [
		'examples: ["ORD-100245"]',
		'examples: ["Order ORD-100245"]',
		`examples: ['{"orderId":"ORD-100245","total":129.99}']`,
		'External_ID__c = "CUST-12345"',
		"ISO-8601, ISO-27001, SHA-256, RFC-5988, SO-1043, APP-9876543210",
	];
	for (const text of examples) assert.deepEqual(lintText(`A:\n  ${text}\n`), [], text);
});

test("lintText flags bulk-load override placeholders without their path, not the full path", () => {
	const name = "bulk-load override placeholder without its import.<adaptor>.bulkLoad. path";
	for (const text of ["INSERT INTO {{tableName}} SELECT 1", "FROM {{{preMergeTemporaryTable}}} s", "USING {{ preMergeTemporaryTable }}"]) {
		assert.deepEqual(lintText(`A:\n  description: ${text}\n`), [name], text);
	}
	for (const text of [
		"MERGE INTO {{{import.rdbms.bulkLoad.tableName}}} USING {{{import.rdbms.bulkLoad.preMergeTemporaryTable}}}",
		"INSERT INTO {{{import.jdbc.bulkLoad.tableName}}}",
		"tableName: WAREHOUSE.PUBLIC.CUSTOMERS",
	]) {
		assert.deepEqual(lintText(`A:\n  description: ${text}\n`), [], text);
	}
});

test("lintText flags full-path bulk-load override placeholders in double braces, not triple", () => {
	const name = "bulk-load override placeholder in double braces — only triple braces pass the table name through unescaped";
	for (const text of [
		"USING {{import.rdbms.bulkLoad.preMergeTemporaryTable}} AS s",
		"INSERT INTO {{ import.jdbc.bulkLoad.tableName }} SELECT 1",
	]) {
		assert.deepEqual(lintText(`A:\n  description: ${text}\n`), [name], text);
	}
	for (const text of [
		"USING {{{import.rdbms.bulkLoad.preMergeTemporaryTable}}} AS s",
		"INSERT INTO {{{import.jdbc.bulkLoad.tableName}}} SELECT 1",
	]) {
		assert.deepEqual(lintText(`A:\n  description: ${text}\n`), [], text);
	}
});

test("lintText flags the Mongoose type-wrapper leak", () => {
	const text = "Mapping:\n  properties:\n    type:\n      type: array\n";
	assert.deepEqual(lintText(text), ["mongoose type-wrapper (property named `type` holding an array)"]);
});

test("lintLines gives the line of every match, escaped and multi-line signatures included", () => {
	const key = "issue-tracker key outside quotes";
	const text = [
		"A:",
		"  description: Fixed by ABC-12345.",
		'  examples: ["ORD-100245"]',
		"  x-celigo-ai-guidance: Until XYZ-123456 ships, retry.",
		'  kind: { "x\\u002Dceligo-canon": { decision: open } }',
		"  properties:",
		"    type:",
		"      type: array",
		"",
	].join("\n");
	assert.deepEqual(lintLines(text), [
		{ line: 2, name: key },
		{ line: 4, name: key },
		{ line: 5, name: "mentions x-celigo-canon — the public bundles strip these validation-decision records" },
		{ line: 6, name: "mongoose type-wrapper (property named `type` holding an array)" },
	]);
	assert.deepEqual(lintLines("A:\n  type: object\n"), []);
});
