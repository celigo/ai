import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { guardReport } from "./check-sync-guards.mjs";
import { planSync } from "./sync-schemas.mjs";
import { parseBlocks } from "./yaml-blocks.mjs";

const EXPORT = "specs/v1/export/components/schemas";
const KEY = "issue-tracker key outside quotes";

function report({ synced, tree, localFiles = {}, editorial = {} }) {
	const ias = {
		ref: "pr-head",
		has: (path) => Object.hasOwn(tree, path),
		read: (path) => tree[path],
		outline: (path) => parseBlocks(tree[path]),
		isPublished: () => true,
	};
	const plan = planSync({ map: { synced, editorial }, ias, localFiles: new Map(Object.entries(localFiles)) });
	return guardReport(plan, ias);
}

test("passes a clean ref with nothing to report", () => {
	const result = report({
		synced: { "skills/exp/references/schemas/request.yml": `${EXPORT}/request.yml` },
		tree: { [`${EXPORT}/request.yml`]: "Request:\n  type: object\n" },
	});
	assert.deepEqual(result, { errors: [], warnings: [] });
});

test("reports a lint failure at its line in the IAS file, once for every skill that ships it", () => {
	const source = [
		"Request:",
		"  properties:",
		"    kind:",
		"      x-celigo-canon:",
		"        decision: open",
		"        reason: tracked as ABC-12345",
		"      description: Retried until ABC-12345 ships.",
		"    empty:",
		"      x-internal-only:",
		"        x-internal: true",
		"",
	].join("\n");
	const result = report({
		synced: {
			"skills/exp/references/schemas/request.yml": `${EXPORT}/request.yml`,
			"skills/flows/references/schemas/request.yml": `${EXPORT}/request.yml`,
		},
		tree: { [`${EXPORT}/request.yml`]: source },
	});
	assert.deepEqual(result.errors, [{ file: `${EXPORT}/request.yml`, line: 7, message: `${KEY} (synced into exp, flows)` }]);
	assert.deepEqual(result.warnings, []);
});

test("warns, without failing, on a mapped source that moved and the dangling refs its local copy keeps", () => {
	const result = report({
		synced: { "skills/exp/references/schemas/preview.yml": `${EXPORT}/preview.yml` },
		localFiles: { "skills/exp/references/schemas/preview.yml": "Preview:\n  $ref: './page.yml#/Page'\n" },
		tree: {},
	});
	assert.deepEqual(result.errors, []);
	assert.deepEqual(
		result.warnings.map((w) => w.message),
		[
			`${EXPORT}/preview.yml is missing at pr-head, and celigo/ai scripts/sync-map.json maps it to skills/exp/references/schemas/preview.yml — once this change is on main, re-point that entry in celigo/ai`,
			"skills/exp/references/schemas/preview.yml: $ref ./page.yml#/Page — skills/exp/references/schemas/page.yml is not present (follows from the missing mapped source; clears when the map entry is re-pointed)",
		],
	);
});

test("fails on the dangling refs a lint failure leaves behind, and on a missing $ref target", () => {
	const result = report({
		synced: {
			"skills/exp/references/schemas/base.yml": `${EXPORT}/base.yml`,
			"skills/exp/references/schemas/request.yml": `${EXPORT}/request.yml`,
		},
		localFiles: { "skills/exp/references/schemas/base.yml": "Base:\n  $ref: './cdc.yml#/Cdc'\n" },
		tree: {
			[`${EXPORT}/base.yml`]: "Base:\n  description: Known issue ABC-12345.\n",
			[`${EXPORT}/request.yml`]: "Request:\n  $ref: './gone.yml#/Gone'\n",
		},
	});
	assert.deepEqual(result.warnings, []);
	assert.deepEqual(result.errors, [
		{ file: `${EXPORT}/base.yml`, line: 2, message: `${KEY} (synced into exp)` },
		{ message: `skills/exp/references/schemas/gone.yml: $ref target ${EXPORT}/gone.yml (from ${EXPORT}/request.yml) missing at pr-head` },
		{ message: "skills/exp/references/schemas/base.yml: $ref ./cdc.yml#/Cdc — skills/exp/references/schemas/cdc.yml is not present" },
		{ message: "skills/exp/references/schemas/request.yml: $ref ./gone.yml#/Gone — skills/exp/references/schemas/gone.yml is not present" },
	]);
});

test("finds the source line of a mapping stripping emptied to {}", () => {
	const source = [
		"Request:",
		"  properties:",
		"    ABC-12345:",
		"      properties:",
		"        gate:",
		"          x-internal: true",
		"",
	].join("\n");
	const result = report({
		synced: { "skills/exp/references/schemas/request.yml": `${EXPORT}/request.yml` },
		tree: { [`${EXPORT}/request.yml`]: source },
	});
	assert.deepEqual(result.errors, [{ file: `${EXPORT}/request.yml`, line: 3, message: `${KEY} (synced into exp)` }]);
});

const cli = fileURLToPath(new URL("check-sync-guards.mjs", import.meta.url));

test("the CLI exits 2 without an IAS checkout, or when the ref does not resolve", () => {
	assert.equal(spawnSync(process.execPath, [cli]).status, 2);
	const dir = mkdtempSync(join(tmpdir(), "check-sync-guards-"));
	try {
		spawnSync("git", ["-C", dir, "init", "-q"]);
		const run = spawnSync(process.execPath, [cli, "--ias", dir, "--ref", "HEAD"], { encoding: "utf8" });
		assert.equal(run.status, 2);
		assert.match(run.stderr, /HEAD does not resolve/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
