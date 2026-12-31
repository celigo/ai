/**
 * A dependency-free outline of block-style YAML: enough to find, resolve and delete nodes in the
 * integrator-api-specs component files without a YAML parser.
 *
 * Every mapping entry and sequence item becomes a node that knows its lines and its children.
 * Values written inline or on the line after their key — scalars, block scalars (`|`, `>`), flow
 * collections, multi-line plain or quoted scalars — stay opaque text owned by their entry or item.
 * Anchors and tags in front of a key are skipped. Complex keys (`? key`) and multi-document streams
 * are not modeled: a structural line the outline cannot place is listed in `unparsed`, so a caller
 * can refuse to edit a file it does not fully understand.
 */

// YAML's white space is a space or a tab; JavaScript's `trim` also drops characters YAML reads as text.
const trimYaml = (text) => text.replace(/^[ \t]+|[ \t\r]+$/g, "");
const indentOf = (line) => line.length - line.replace(/^[ \t]+/, "").length;
const stripComment = (value) => trimYaml(value.replace(/(?:^|[ \t]+)#.*$/, ""));
const NODE_PROPERTIES = /^(?:[&!]\S*[ \t]+)+/;
const QUOTED_KEY = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*')[ \t]*:(?=[ \t]|$)/;
// A plain key may hold `#` and `:` — only ` #` starts a comment and only `: ` ends the key.
const PLAIN_KEY = /^((?:[^\s#'"?:,[\]{}&*!|>%@`-]|-(?=\S))(?:[^\s:]|:(?=\S)|[ \t]+(?=[^\s#]))*?)[ \t]*:(?=[ \t]|$)/;
const DOCUMENT_MARKER = /^(?:---|\.\.\.)(?:[ \t]|$)|^%/;
const FALSY_SCALAR = /^(?:false|False|FALSE|null|Null|NULL|~|""|''|\.nan|\.NaN|\.NAN)?$/;
const KEEP_CHOMPED_SCALAR = /^[|>](?:[1-9]?\+|\+[1-9])/;
const FLOW_REF = /(?:^\{|,)[ \t]*(?:\$ref|"\$ref"|'\$ref')[ \t]*:[ \t]*(['"]?)([^'"\s,}]+)\1[ \t]*(?=[,}])/;

const unescapeDoubleQuoted = (body) =>
	body.replace(/\\(?:x([0-9A-Fa-f]{2})|u([0-9A-Fa-f]{4})|U([0-9A-Fa-f]{8})|(["\\/]))/g, (_, x, u, U, char) =>
		char ?? String.fromCodePoint(Number.parseInt(x ?? u ?? U, 16)),
	);

function unquote(text) {
	if (text.startsWith("'")) return text.slice(1, -1).replaceAll("''", "'");
	if (text.startsWith('"')) return unescapeDoubleQuoted(text.slice(1, -1));
	return text;
}

/** An inline value with its comment dropped; a bare anchor or tag (`key: &a`) heads a block value. */
const inlineValue = (raw) => {
	const value = stripComment(raw);
	return /^(?:[&!]\S*[ \t]*)+$/.test(value) ? "" : value;
};

function splitKey(content) {
	const properties = NODE_PROPERTIES.exec(content)?.[0] ?? "";
	const rest = content.slice(properties.length);
	const quoted = QUOTED_KEY.exec(rest);
	const match = quoted ?? PLAIN_KEY.exec(rest);
	if (!match) return null;
	const key = quoted ? unquote(match[1]) : match[1].trim();
	const length = properties.length + match[0].length;
	return { key, value: inlineValue(content.slice(length)), length };
}

const makeNode = (kind, col, start, entry = null) => ({
	kind,
	col,
	start,
	end: start,
	key: entry?.key ?? null,
	value: entry?.value ?? "",
	keyEnd: entry ? col + entry.length : col + 1,
	parent: null,
	children: [],
});

function canHold(parent, node) {
	if (parent.kind === "root") return true;
	if (parent.value) return false;
	if (parent.col < node.col) return true;
	// A block sequence may sit at its key's own indent: `key:\n- a`.
	const sequenceAtKeyIndent = parent.kind === "entry" && node.kind === "item";
	return parent.col === node.col && sequenceAtKeyIndent && parent.children.every((c) => c.kind === "item");
}

const isTrailingTrivia = (line, col) => {
	const content = trimYaml(line);
	return content === "" || (content.startsWith("#") && indentOf(line) <= col);
};

const lastDescendant = (node) => (node.children.length ? lastDescendant(node.children.at(-1)) : node);

function setEnds(lines, order) {
	const position = new Map(order.map((node, i) => [node, i]));
	for (const node of order) {
		const next = order[position.get(lastDescendant(node)) + 1];
		let end = (next ? next.start : lines.length) - 1;
		while (end > node.start && isTrailingTrivia(lines[end], node.col)) end--;
		node.end = end;
	}
}

/** Nodes a structural line opens: an entry, an item, or an item plus the entry written on its dash line. */
function lineNodes(content, col, i) {
	const dash = /^-(?:[ \t]+|$)/.exec(content);
	if (!dash) {
		const entry = splitKey(content);
		return entry ? [makeNode("entry", col, i, entry)] : [];
	}
	const item = makeNode("item", col, i);
	const rest = content.slice(dash[0].length);
	if (/^-(?:[ \t]+|$)/.test(rest)) return [item, ...lineNodes(rest, col + dash[0].length, i)];
	const entry = rest && !rest.startsWith("#") ? splitKey(rest) : null;
	if (entry) return [item, makeNode("entry", col + dash[0].length, i, entry)];
	item.value = inlineValue(rest);
	return [item];
}

/** A `#` that YAML reads as a comment unless it sits inside a quoted or block scalar. */
const isHashStart = (line, i) => line[i] === "#" && (i === 0 || /[ \t\r]/.test(line[i - 1]));
const lineEnd = (line) => (line.endsWith("\r") ? line.length - 1 : line.length);
const BLOCK_HEADER = /^[|>](?:[1-9][+-]?|[+-][1-9]?)?(?=[ \t]|$)/;
const ENDS_PLAIN_IN_FLOW = /[ \t,[\]{}]/;

/** Index just past the quote that closes a quoted scalar, or -1 when it runs past the line. */
function closeQuote(line, from, end, quote) {
	for (let p = from; p < end; p++) {
		if (quote === '"' && line[p] === "\\") p++;
		else if (line[p] === quote) {
			if (quote === "'" && line[p + 1] === "'") p++;
			else return p + 1;
		}
	}
	return -1;
}

/**
 * Sorts every `#` that could start a YAML comment — at a line's start or after a space or tab — into
 * `comments` and `unresolved`. A plain scalar can't hold ` #`, so such a `#` is text only inside a
 * quoted or block scalar; the scanner follows those from where a value starts, and a `#` it can't
 * place for certain is unresolved. It fails closed: once a line is one YAML forbids or parsers read
 * differently (an unplaced line, content below a finished value, a tab in an indent or in a line of
 * white space, an indent holding a byte-order mark or other white space YAML reads as text, a quoted
 * scalar or flow collection still open where the outline sees structure, a lone CR, the file's last
 * character included), every later `#` is unresolved. A comment line that ends a block scalar is
 * unresolved too when a line of white space below it would join the scalar once the comment is
 * deleted. `lastLine` is the index of the file's last line.
 */
function hashScanner(lastLine) {
	const comments = [];
	const unresolved = [];
	const keepBlocks = [];
	let context = null;
	let lost = false;
	let lostAt;
	let emptyBlockAbove = false;
	/** The block scalar a comment line just ended, and where the comments below it start in `comments`. */
	let endedBlock = null;

	/** Record the `#` at `at`, or else the line's first: past where the scanner can follow, any may be a comment. */
	const markUnresolved = (line, i, at = line.indexOf("#")) => {
		if (at !== -1) unresolved.push({ line: i, col: at });
	};
	/** Whether the scanner has lost track, now (a lone CR) or earlier; the line's `#` is unresolved then. */
	const isLost = (line, i) => {
		if (!lost && !/\r(?!$)/.test(line) && !(i === lastLine && line.endsWith("\r"))) return false;
		lost = true;
		lostAt ??= i;
		context = null;
		markUnresolved(line, i);
		return true;
	};
	/** Stop following the text: this line's `#` (or the one at `at`) and every later one is unresolved. */
	const lose = (line, i, at) => {
		lost = true;
		lostAt ??= i;
		context = null;
		markUnresolved(line, i, at);
	};
	const skipBlanks = (line, p) => {
		while (p < lineEnd(line) && (line[p] === " " || line[p] === "\t")) p++;
		return p;
	};
	/** Content indented with a tab, which YAML parsers disagree on; a comment line may start with one. */
	const tabIndented = (line) => /^[ \t]*\t[ \t]*[^ \t#\r]/.test(line);
	/** An indent `trimStart` reads too wide: a byte-order mark or other white space YAML reads as text. */
	const unevenIndent = (line) => /^[ \t]*[^\S \t\r]/.test(line);

	/** Whether a line of only spaces and tabs below `block` joins it once the comment lines between go. */
	function joinsBlock(line, block) {
		// stripComments deletes these lines with the comment above a keep-chomped scalar's end.
		if (block.keep) return false;
		const spaces = /^ */.exec(line)[0].length;
		return spaces < lineEnd(line) || spaces > block.indent;
	}

	/** Below a block scalar that a comment line ended, keep those comments if this line would join it. */
	function whiteLine(line) {
		if (!endedBlock || comments.length === endedBlock.from || !joinsBlock(line, endedBlock.block)) return;
		for (const comment of comments.splice(endedBlock.from)) unresolved.push({ ...comment, joinsBlock: true });
	}

	/** The rest of a line after a complete value: nothing, or a comment. */
	function afterValue(line, i, from) {
		const p = skipBlanks(line, from);
		context = { kind: "trail" };
		if (p === lineEnd(line)) return;
		if (isHashStart(line, p)) comments.push({ line: i, col: p });
		else lose(line, i, line[p] === "#" ? p : undefined);
	}

	/** A plain scalar, or a line it runs on to; a `: ` or a leading `? ` there would open a mapping instead. */
	function plain(line, i, from) {
		context = { kind: "plain" };
		const end = lineEnd(line);
		const start = skipBlanks(line, from);
		if (line[start] === "?" && (start + 1 === end || /[ \t]/.test(line[start + 1]))) return lose(line, i);
		for (let p = from; p < end; p++) {
			if (isHashStart(line, p)) {
				comments.push({ line: i, col: p });
				context = { kind: "trail" };
				return;
			}
			if (line[p] === ":" && (p + 1 === end || /[ \t]/.test(line[p + 1]))) return lose(line, i);
		}
	}

	function quoted(line, i, from) {
		const close = closeQuote(line, from, lineEnd(line), context.quote);
		if (close !== -1) afterValue(line, i, close);
	}

	function flow(line, i, from) {
		const f = context;
		const end = lineEnd(line);
		const closeBracket = (p) => {
			f.depth--;
			f.mode = "after";
			return f.depth === 0 ? (afterValue(line, i, p + 1), true) : false;
		};
		for (let p = from; p < end; p++) {
			if (f.quote) {
				const close = closeQuote(line, p, end, f.quote);
				if (close === -1) return;
				f.quote = null;
				f.mode = "after";
				p = close - 1;
				continue;
			}
			const char = line[p];
			if (char === " " || char === "\t") continue;
			if (isHashStart(line, p)) {
				// A comment ends a plain scalar; text after it would join the scalar once the comment goes.
				if (f.mode === "plain") f.mode = "after";
				return void comments.push({ line: i, col: p });
			}
			const separated = p + 1 >= end || ENDS_PLAIN_IN_FLOW.test(line[p + 1]);
			if (char === "]" || char === "}") {
				if (closeBracket(p)) return;
			} else if (f.mode === "plain") {
				if (char === "," || (char === ":" && separated)) f.mode = "node";
				else if (char === "[" || char === "{") return lose(line, i);
			} else if (f.mode === "after") {
				if (char === "," || char === ":") f.mode = "node";
				else return lose(line, i, char === "#" ? p : undefined);
			} else if (char === '"' || char === "'") f.quote = char;
			else if (char === "[" || char === "{") f.depth++;
			else if (char === "&" || char === "!" || char === "*") {
				while (p + 1 < end && !ENDS_PLAIN_IN_FLOW.test(line[p + 1])) p++;
				if (char === "*") f.mode = "after";
			} else if (char === "," || ((char === "?" || char === ":") && separated)) continue;
			else if ("#|>@`%".includes(char) || (char === "-" && separated)) return lose(line, i, char === "#" ? p : undefined);
			else f.mode = "plain";
		}
	}

	/** A block scalar's header; its text is the lines indented at least as far as its first line. */
	function blockHeader(line, i, from, owner) {
		const header = BLOCK_HEADER.exec(line.slice(from, lineEnd(line)))?.[0];
		if (header === undefined) return lose(line, i);
		const indicator = /[1-9]/.exec(header)?.[0];
		const keep = header.includes("+");
		const block = { kind: "block", owner, indent: indicator ? owner + Number(indicator) : null, keep, ended: false, lastText: i };
		if (keep) keepBlocks.push(block);
		afterValue(line, i, from + header.length);
		if (context?.kind === "trail") context = block;
	}

	function blockLine(line, i) {
		const block = context;
		const spaces = /^ */.exec(line)[0].length;
		const rest = line.slice(spaces, lineEnd(line));
		if (!block.ended) {
			// A tab short of the text's indent: YAML parsers disagree on what that line is.
			if (/^[ \t]*\t/.test(rest) && (block.indent === null || spaces < block.indent)) return lose(line, i);
			if (!rest.replace(/[ \t]/g, "")) return;
			block.indent ??= spaces;
			if (block.indent > block.owner && spaces >= block.indent) {
				block.lastText = i;
				return;
			}
			block.ended = true;
			endedBlock = { block, from: comments.length };
		}
		trailLine(line, i);
	}

	/** A line below a complete value: blank, or a comment line; anything else is out of the outline. */
	function trailLine(line, i) {
		const p = skipBlanks(line, 0);
		if (p === lineEnd(line)) return;
		if (isHashStart(line, p)) comments.push({ line: i, col: p });
		else lose(line, i);
	}

	/** Lex a value from where it starts; `owner` is the column a block scalar's indent counts from. */
	function value(line, i, from, owner) {
		emptyBlockAbove = false;
		endedBlock = null;
		if (isLost(line, i)) return;
		if (tabIndented(line) || unevenIndent(line)) return lose(line, i);
		context = null;
		let p = skipBlanks(line, from);
		while (line[p] === "&" || line[p] === "!") {
			while (p < lineEnd(line) && line[p] !== " " && line[p] !== "\t") p++;
			p = skipBlanks(line, p);
		}
		if (p === lineEnd(line)) return;
		const char = line[p];
		const indicator = /[-?:]/.test(char) && (p + 1 === lineEnd(line) || /[ \t]/.test(line[p + 1]));
		if (isHashStart(line, p)) comments.push({ line: i, col: p });
		else if (char === '"' || char === "'") {
			context = { kind: "quote", quote: char };
			quoted(line, i, p + 1);
		} else if (char === "[" || char === "{") {
			context = { kind: "flow", depth: 1, mode: "node", quote: null };
			flow(line, i, p + 1);
		} else if (char === "|" || char === ">") blockHeader(line, i, p, owner);
		else if (indicator || "#,]}@`%".includes(char)) lose(line, i);
		else plain(line, i, p);
	}

	/** A line inside the value the last structural line opened, or a blank line. */
	function continueValue(line, i) {
		if (isLost(line, i)) return;
		// Other white space (a no-break space, U+2028) is text to YAML, though `trim` drops it.
		const blank = /^[ \t]*\r?$/.test(line);
		if (blank) whiteLine(line);
		// Parsers disagree on a line of white space holding a tab once a comment line above it goes.
		if (blank && line.includes("\t")) return lose(line, i);
		if (context === null) return blank ? undefined : lose(line, i);
		if (context.kind === "quote") quoted(line, i, 0);
		else if (context.kind === "block") blockLine(line, i);
		else if (tabIndented(line)) lose(line, i);
		else if (context.kind === "plain") plain(line, i, 0);
		else if (context.kind === "flow") flow(line, i, 0);
		else trailLine(line, i);
	}

	/** A line the outline reads as structure; a quoted scalar or flow collection must have closed. */
	function startLine(i) {
		if (context?.kind === "quote" || context?.kind === "flow") {
			lost = true;
			lostAt ??= i;
		}
		// Below a block scalar with no text, deleting a comment line could pull the next lines into it.
		if (context?.kind === "block") {
			emptyBlockAbove = context.indent === null;
			endedBlock ??= { block: context, from: comments.length };
		}
		context = null;
	}

	function commentLine(line, i, col) {
		if (isLost(line, i)) return;
		if (unevenIndent(line)) return lose(line, i, col);
		if (isHashStart(line, col) && !emptyBlockAbove) comments.push({ line: i, col });
		else markUnresolved(line, i, col);
	}

	/** A directive, or `---` or `...` with nothing but a comment after it; a node after a marker isn't outlined. */
	function markerLine(line, i) {
		emptyBlockAbove = false;
		endedBlock = null;
		if (isLost(line, i)) return;
		if (line.startsWith("%")) return plain(line, i, 0);
		const p = skipBlanks(line, 3);
		if (p === lineEnd(line)) return;
		if (isHashStart(line, p)) comments.push({ line: i, col: p });
		else lose(line, i);
	}

	const unplaced = (line, i) => lose(line, i);
	const result = () => ({ comments, unresolved, lostAt, keepEnds: keepBlocks.map((b) => b.lastText) });
	return { value, continueValue, startLine, commentLine, markerLine, unplaced, result };
}

/** A scalar written on the line after its key (`description:` then `"…"`) is that key's value. */
function claimValueLine(stack, content, col) {
	const owner = stack.findLast((node) => node.col < col);
	const complexKey = /^[?:](?:[ \t]|$)/.test(content);
	if (complexKey || owner.kind === "root" || owner.value || owner.children.length > 0) return null;
	owner.value = stripComment(content);
	return owner.col;
}

/**
 * Outline a YAML text: `{ lines, root, unparsed, comments, unresolved, lostAt, keepEnds }`. Each node has
 * `kind`, `key`, `value`, `col`, `start`, `end`, `parent` and `children`; `unparsed` lists the
 * structural lines no node could own. `comments` gives each comment as `{ line, col }` (0-based),
 * `col` being where its `#` is; `unresolved` gives, the same way, each `#` that could start a comment
 * but that the outline can't place as one or as scalar text, at most one per line, and also each
 * comment line that must stay because a block scalar above would take in the line of white space
 * below it (flagged `joinsBlock`); `lostAt` is the first line from which it can't place any
 * (undefined when there is none). `keepEnds` lists the last text line of each keep-chomped block
 * scalar (`|+`, `>+`).
 */
export function parseBlocks(text) {
	const lines = text.split("\n");
	const root = { ...makeNode("root", -1, -1), end: lines.length - 1 };
	const order = [];
	const unparsed = [];
	const hashes = hashScanner(lines.length - 1);
	const stack = [root];
	let opaqueCol = Number.POSITIVE_INFINITY;
	lines.forEach((line, i) => {
		const content = trimYaml(line);
		const col = indentOf(line);
		if (!content || col > opaqueCol) return void hashes.continueValue(line, i);
		opaqueCol = Number.POSITIVE_INFINITY;
		hashes.startLine(i);
		if (content.startsWith("#")) return void hashes.commentLine(line, i, col);
		if (col === 0 && DOCUMENT_MARKER.test(content)) {
			// A node in the next document can't belong to one in this document.
			stack.length = 1;
			return void hashes.markerLine(line, i);
		}
		const nodes = lineNodes(content, col, i);
		if (nodes.length === 0) {
			const claimed = claimValueLine(stack, content, col);
			if (claimed === null) {
				unparsed.push(i);
				hashes.unplaced(line, i);
			} else {
				opaqueCol = claimed;
				hashes.value(line, i, col, claimed);
			}
			return;
		}
		for (const node of nodes) {
			while (!canHold(stack.at(-1), node)) stack.pop();
			node.parent = stack.at(-1);
			node.parent.children.push(node);
			stack.push(node);
			order.push(node);
			if (node.value) opaqueCol = node.col;
		}
		hashes.value(line, i, nodes.at(-1).keyEnd, nodes.at(-1).col);
	});
	setEnds(lines, order);
	return { lines, root, unparsed, ...hashes.result() };
}

const decodePercent = (text) =>
	text.replace(/(?:%[0-9A-Fa-f]{2})+/g, (run) =>
		new TextDecoder().decode(Uint8Array.from(run.slice(1).split("%"), (hex) => Number.parseInt(hex, 16))),
	);

/** A JSON pointer's reference tokens (`#/a~1b/0` → ["a/b", "0"]), or null when it is not one. */
function pointerSegments(pointer) {
	const path = pointer.replace(/^#/, "");
	if (path === "") return [];
	if (!path.startsWith("/")) return null;
	return path
		.slice(1)
		.split("/")
		.map((s) => decodePercent(s).replaceAll("~1", "/").replaceAll("~0", "~"));
}

/** The node a JSON pointer (`#/A/b/0`) names in a parsed document, or null. */
export function nodeAt(doc, pointer) {
	const segments = pointerSegments(pointer);
	if (segments === null) return null;
	let node = doc.root;
	for (const segment of segments) {
		const isSequence = node.children.length > 0 && node.children.every((c) => c.kind === "item");
		if (isSequence) node = /^(?:0|[1-9]\d*)$/.test(segment) ? node.children[Number(segment)] : undefined;
		else node = node.children.find((c) => c.kind === "entry" && c.key === segment);
		if (!node) return null;
	}
	return node;
}

/** JavaScript truthiness of a YAML scalar, which is what Redocly tests a flag with. */
function isTruthyScalar(raw) {
	const value = raw.replace(NODE_PROPERTIES, "").trim();
	if (FALSY_SCALAR.test(value)) return false;
	const number = Number(value);
	return Number.isNaN(number) || number !== 0;
}

/** Whether a node's value is a mapping carrying a truthy `x-internal` flag. */
export function isInternal(node) {
	return node.children.some(
		(c) => c.kind === "entry" && c.key === "x-internal" && (c.children.length > 0 || isTruthyScalar(c.value)),
	);
}

/** The `$ref` a node's value is — a block `$ref:` child or a flat flow `{ $ref: … }` — or null. */
export function refOf(node) {
	const entry = node.children.find((c) => c.kind === "entry" && c.key === "$ref");
	const flat = node.value.startsWith("{") && !/[{[]/.test(node.value.slice(1));
	const raw = entry ? unquote(entry.value) : flat ? FLOW_REF.exec(node.value)?.[2] : undefined;
	if (!raw) return null;
	const hash = raw.indexOf("#");
	return { raw, file: hash === -1 ? raw : raw.slice(0, hash), pointer: hash === -1 ? "" : raw.slice(hash) };
}

const isInlineFirstEntry = (node) => node.parent.kind === "item" && node.parent.start === node.start;

function leadingCommentStart(lines, node) {
	let start = node.start;
	if (isInlineFirstEntry(node)) return start;
	while (start > 0 && lines[start - 1].trim().startsWith("#") && indentOf(lines[start - 1]) === node.col) start--;
	return start;
}

/** Lines where a keep-chomped block scalar (`|+`, `>+`) ends: blank lines after them are its text. */
function keepChompedEnds(node, ends = new Set()) {
	for (const child of node.children) {
		if (KEEP_CHOMPED_SCALAR.test(child.value.replace(NODE_PROPERTIES, ""))) ends.add(child.end);
		keepChompedEnds(child, ends);
	}
	return ends;
}

/**
 * The lines the cuts remove. Each cut takes its leading comments and itself, and also the blank
 * lines after it when what stays above it is blank, the start of the file or of its parent, or the
 * end of a keep-chomped scalar (whose text those blanks would join), or when only blanks follow.
 * Otherwise those blanks keep separating what remains.
 */
function droppedLines(doc, cuts) {
	const { lines, root } = doc;
	const keepEnds = keepChompedEnds(root);
	const last = lines.at(-1) === "" ? lines.length - 2 : lines.length - 1;
	const dropped = new Set();
	for (const node of [...cuts].sort((a, b) => a.start - b.start)) {
		const from = leadingCommentStart(lines, node);
		let above = from - 1;
		while (above >= 0 && dropped.has(above)) above--;
		let after = node.end;
		while (after < last && lines[after + 1].trim() === "") after++;
		const blankAbove = above < 0 || lines[above].trim() === "" || above === node.parent.start;
		const to = blankAbove || keepEnds.has(above) || after === last ? after : node.end;
		for (let i = from; i <= to; i++) dropped.add(i);
	}
	return dropped;
}

/** Move the dashes on an item's line onto its first surviving entry when the entry on the dash line is cut. */
function dashTransfer(lines, node, cuts) {
	const item = node.parent;
	const heir = item.children.find((c) => c !== node && !cuts.has(c));
	if (!heir) return null;
	let first = item;
	while (first.parent.kind === "item" && first.parent.start === item.start) first = first.parent;
	const dashes = lines[item.start].slice(first.col, node.col);
	const line = lines[heir.start];
	return [heir.start, `${line.slice(0, first.col)}${dashes}${line.slice(node.col)}`];
}

/** Kept nodes whose every child is cut: their value must still read as an empty mapping or sequence. */
function* emptiedNodes(node, cuts) {
	for (const child of node.children) {
		if (cuts.has(child)) continue;
		if (child.children.length > 0 && child.children.every((c) => cuts.has(c))) yield child;
		else yield* emptiedNodes(child, cuts);
	}
}

function emptyValue(line, node) {
	const empty = node.children[0].kind === "item" ? "[]" : "{}";
	if (node.kind === "entry") return `${line.slice(0, node.keyEnd)} ${empty}${line.slice(node.keyEnd)}`;
	return `${line.slice(0, node.col)}- ${empty}${line.endsWith("\r") ? "\r" : ""}`;
}

function applyCuts(doc, cuts) {
	const { lines, root } = doc;
	const dropped = droppedLines(doc, cuts);
	const replaced = new Map();
	for (const node of cuts) {
		const transfer = isInlineFirstEntry(node) ? dashTransfer(lines, node, cuts) : null;
		if (transfer) replaced.set(...transfer);
	}
	for (const node of emptiedNodes(root, cuts)) {
		replaced.set(node.start, emptyValue(replaced.get(node.start) ?? lines[node.start], node));
	}
	const out = lines
		.flatMap((line, i) => {
			if (replaced.has(i)) return [replaced.get(i)];
			return dropped.has(i) ? [] : [line];
		})
		.join("\n");
	// A document whose every top-level entry is cut is still a mapping.
	if (!root.children.every((c) => cuts.has(c))) return out;
	const kept = out.trimEnd();
	return `${kept}${kept ? "\n" : ""}{}\n`;
}

/** Discriminator mapping entries that name a variant whose `$ref` item was just removed. */
function staleMappingEntries(node, removed, internalRef) {
	if (node.kind !== "entry") return [];
	const refs = new Set(removed.filter((c) => c.kind === "item").map((c) => internalRef(c)?.raw).filter(Boolean));
	if (refs.size === 0) return [];
	const discriminator = node.parent.children.find((c) => c.kind === "entry" && c.key === "discriminator");
	const mapping = discriminator?.children.find((c) => c.kind === "entry" && c.key === "mapping");
	return mapping ? mapping.children.filter((c) => c.kind === "entry" && refs.has(unquote(c.value))) : [];
}

/**
 * Strip `x-internal` nodes the way Redocly's `remove-x-internal` decorator does when
 * integrator-api-specs bundles its public specs: every mapping entry or sequence item whose value
 * carries a truthy `x-internal`, or is a `$ref` to such a node (`isInternalRef({ raw, file, pointer })`
 * decides), is deleted, along with discriminator mapping entries naming a deleted `$ref` variant; a
 * mapping or sequence emptied by those deletions is deleted from its parent in turn, one level up
 * only (a parent emptied that way stays, as `{}` or `[]`); `required` lists are left alone.
 * Comments inside a deleted node and comment lines directly above it at its indent go with it,
 * and so do the blank lines after it unless they still separate what remains. Unlike Redocly,
 * flags inside example values are stripped too. Returns the text unchanged when nothing is flagged.
 */
export function stripInternal(text, isInternalRef = () => false) {
	const doc = parseBlocks(text);
	const internalRef = (node) => {
		const ref = refOf(node);
		return ref !== null && isInternalRef(ref) ? ref : null;
	};
	const cuts = new Set();
	const visit = (node) => {
		const removed = node.children.filter((child) => isInternal(child) || internalRef(child) !== null);
		for (const entry of staleMappingEntries(node, removed, internalRef)) cuts.add(entry);
		if (removed.length > 0 && removed.length === node.children.length && node.kind !== "root") {
			cuts.add(node);
			return;
		}
		for (const child of node.children) {
			if (removed.includes(child)) cuts.add(child);
			else visit(child);
		}
	};
	visit(doc.root);
	return cuts.size === 0 ? text : applyCuts(doc, cuts);
}

/**
 * Delete every comment `parseBlocks` finds, as the published OpenAPI documents drop them: a
 * comment line goes whole, and a comment after a value goes with the spaces and tabs before it.
 * Below a keep-chomped scalar (`|+`, `>+`), the blank lines after a dropped comment go too, or they
 * would join its text. A `#` it lists as unresolved stays: callers refuse such a text. Returns the
 * text unchanged when it holds no comment.
 */
export function stripComments(text) {
	const doc = parseBlocks(text);
	if (doc.comments.length === 0) return text;
	const out = [...doc.lines];
	for (const { line, col } of doc.comments) {
		const original = doc.lines[line];
		const cr = original.endsWith("\r") ? "\r" : "";
		const before = original.slice(0, col);
		out[line] = before.replace(/[ \t]/g, "") ? `${before.replace(/[ \t]+$/, "")}${cr}` : null;
	}
	const last = out.at(-1) === "" ? out.length - 2 : out.length - 1;
	const isBlank = (line) => /^[ \t]*\r?$/.test(line);
	for (const end of doc.keepEnds) {
		let i = end + 1;
		while (i <= last && out[i] !== null && isBlank(out[i])) i++;
		if (i > last || out[i] !== null) continue;
		for (; i <= last && (out[i] === null || isBlank(out[i])); i++) out[i] = null;
	}
	const kept = out.filter((line) => line !== null);
	// A dropped last line that had no newline leaves the line break before it in place.
	return `${kept.join("\n")}${out.at(-1) === null && kept.length > 0 ? "\n" : ""}`;
}

/**
 * Delete every mapping entry named `key` (or, when `key` is a function, every entry whose name it
 * accepts), the way integrator-api-specs' `celigo/strip-canon` decorator deletes `x-celigo-canon`
 * from each schema: the entry, comment lines directly above it at its indent, and the blank lines
 * after it unless they still separate what remains, go; a mapping left empty stays, as `{}`.
 * Unlike the decorator, which visits schemas only, entries anywhere go. Returns the text unchanged
 * when no entry matches.
 */
export function stripKey(text, key) {
	const matches = typeof key === "function" ? key : (name) => name === key;
	const doc = parseBlocks(text);
	const cuts = new Set();
	const visit = (node) => {
		for (const child of node.children) {
			if (child.kind === "entry" && matches(child.key)) cuts.add(child);
			else visit(child);
		}
	};
	visit(doc.root);
	return cuts.size === 0 ? text : applyCuts(doc, cuts);
}
