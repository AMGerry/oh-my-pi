/** @jsxImportSource @oh-my-pi/pi-tui */
/**
 * Consecutive `swarm_read` calls gathered in one `ReadGroup({ toolName: "swarm_read" })`:
 * a Tern host gets labelled rows (channel, cursor and counts), the terminal one
 * `Swarm(…)` line each. They open to their `#seq` posts and never carry file
 * links. An ordinary read group keeps its `read` name, title and file links.
 */
import { describe, expect, test } from "bun:test";
import { createRoot, isUiNode, type JSXNode, type UiNode } from "@oh-my-pi/pi-tui";
import { paintNode, staticEnvironment } from "@oh-my-pi/pi-tui/term/paint";
import { visibleWidth } from "@oh-my-pi/pi-tui/text/width";
import { loadThemeSync } from "@oh-my-pi/pi-tui/theme/loader";
import type { TspSpan, TspText } from "@oh-my-pi/pi-wire";
import "../../../src/ui/styles/tools";
import "../../../src/ui/styles/transcript/read-group";
import { READ_PREVIEW_LINES, ReadGroup, ReadGroupBlock, type ReadResult } from "../../../src/ui/transcript/read-group";

const env = staticEnvironment(loadThemeSync("dark"), { hyperlinks: true });
const BOARD = "swarm://swarm-0123456789abcdef0123456789abcdef";
const LABEL_A = "main · 3 posts · read #3 · head #3";
const LABEL_B = "parser · 2 posts · read #5 · head #5";
const ARGS_A = { since: 0 };
const ARGS_B = { channel: "parser", since: 3 };
const POSTS_A =
	"#1 coordinator\n@alice take the lexer\nkeep it small\n#2 alice\nlexer started\n#3 carol\ntests green\nready";
const POSTS_B = "#4 alice · parser\nparser question\n#5 bob\nanswer posted";
const REFUSAL = "Member alice is killed or closing";

function post(seq: number, agent: string, text: string, channel?: string) {
	return {
		seq,
		agent,
		text,
		time: "2026-03-01T10:00:00.000Z",
		mentions: [],
		all: false,
		...(channel ? { channel } : {}),
	};
}

/** What `swarm_read` returns for a message read. */
function readResult(messages: ReturnType<typeof post>[], lastReadSeq: number, head: number): ReadResult {
	const result = { messages, lastReadSeq, head, boardUri: BOARD };
	return {
		content: [{ type: "text", text: JSON.stringify(result) }],
		details: { boardUri: BOARD, status: false, result },
	};
}

const RESULT_A = readResult(
	[
		post(1, "coordinator", "@alice take the lexer\nkeep it small"),
		post(2, "alice", "lexer started"),
		post(3, "carol", "tests green\nready"),
	],
	3,
	3,
);
const RESULT_B = readResult([post(4, "alice", "parser question", "parser"), post(5, "bob", "answer posted")], 5, 5);
const REFUSED: ReadResult = {
	content: [{ type: "text", text: JSON.stringify({ error: REFUSAL, boardUri: "" }) }],
	details: { boardUri: "", status: false, error: REFUSAL },
	isError: true,
};

function boardGroup(showContentPreview = false): ReadGroup {
	return new ReadGroup({ toolName: "swarm_read", showContentPreview });
}

function twoReads(showContentPreview = false): ReadGroup {
	const group = boardGroup(showContentPreview);
	group.updateArgs(ARGS_A, "a");
	group.updateResult(RESULT_A, false, "a");
	group.updateArgs(ARGS_B, "b");
	group.updateResult(RESULT_B, false, "b");
	return group;
}

function plain(value: TspText | undefined): string {
	return typeof value === "string" ? value : (value ?? []).map(part => part.t).join("");
}

interface Shot {
	/** The block's `tool` node props. */
	readonly props: Readonly<Record<string, unknown>>;
	/** Every node's props in the block, depth first (what a native host receives). */
	readonly tree: readonly Readonly<Record<string, unknown>>[];
	/** Text nodes as `{ text, lines }`, depth first. */
	readonly texts: readonly { text: string; lines: number | undefined }[];
	/** Section heads, in order. */
	readonly sections: readonly string[];
	/** Painted rows with styling. */
	readonly painted: readonly string[];
	/** Painted rows without styling or right padding. */
	readonly rows: readonly string[];
}

/** The group's block as a native host and the terminal see it. */
function shot(group: ReadGroup, width = 100): Shot {
	return createRoot(dispose => {
		try {
			const holder = (<col>{ReadGroupBlock({ group }) as unknown as JSXNode}</col>) as unknown as UiNode;
			const block = holder.children()[0];
			if (!isUiNode(block)) throw new Error("read group: block must be one node");
			const tree: Record<string, unknown>[] = [];
			const texts: { text: string; lines: number | undefined }[] = [];
			const sections: string[] = [];
			const walk = (node: UiNode): void => {
				const props = node.props() as Record<string, unknown>;
				tree.push(props);
				if (node.kind === "text") {
					const spans = props.spans as readonly TspSpan[] | undefined;
					texts.push({
						text: typeof props.text === "string" ? props.text : plain(spans),
						lines: props.lines as number | undefined,
					});
				}
				if (node.kind === "section") sections.push(plain(props.head as TspText));
				for (const child of node.children()) walk(child);
			};
			walk(block);
			const painted = paintNode(env, block, width).rows;
			return {
				props: block.props() as Record<string, unknown>,
				tree,
				texts,
				sections,
				painted,
				rows: painted.map(row => Bun.stripANSI(row).trimEnd()),
			};
		} finally {
			dispose();
		}
	});
}

const text = (value: Shot): string => value.rows.join("\n");

describe("a swarm_read group", () => {
	test("a pending read is one row labelled from its arguments", () => {
		const group = boardGroup();
		group.updateArgs(ARGS_B, "b");
		const view = shot(group);
		expect(view.props).toMatchObject({
			name: "swarm_read",
			role: "omp.tool.swarm_read",
			title: "Swarm read",
			target: "parser · after #3",
			targetKind: "text",
			status: "running",
		});
		expect(view.rows).toEqual(["● Swarm(Reading #parser)"]);
	});

	test("one settled read heads with its label, no link and nothing to open", () => {
		const group = boardGroup();
		group.updateArgs(ARGS_A, "a");
		group.updateResult(RESULT_A, false, "a");
		const view = shot(group);
		expect(view.props).toMatchObject({ target: LABEL_A, targetKind: "text", status: "done", collapsible: false });
		expect(view.props.href).toBeUndefined();
		expect(view.rows).toEqual([expect.stringMatching(/^● Swarm\(Read 3 posts \(board #3\)\) \(.+ to expand\)$/)]);
	});

	test("several reads are one label row each to a host and one line each in the terminal", () => {
		const view = shot(twoReads());
		expect(view.props).toMatchObject({ target: "2 reads", status: "done" });
		expect(view.texts.map(item => item.text)).toEqual([LABEL_A, LABEL_B]);
		expect(view.rows).toHaveLength(2);
		expect(view.rows[0]).toContain("Swarm(Read 3 posts (board #3))");
		expect(view.rows[1]).toContain("Swarm(Read 2 posts in #parser (board #5))");
	});

	test("with previews on, each read's posts show under its label, clamped while folded and whole once opened", () => {
		const group = twoReads(true);
		const closed = shot(group);
		expect(closed.props).toMatchObject({ target: "2 reads", collapsible: true, collapsed: true });
		expect(closed.sections).toEqual([LABEL_A, LABEL_B]);
		expect(closed.texts).toEqual([
			{ text: POSTS_A, lines: READ_PREVIEW_LINES },
			{ text: POSTS_B, lines: READ_PREVIEW_LINES },
		]);
		expect(text(closed)).toContain("#1 coordinator");
		expect(text(closed)).not.toContain("#3 carol");
		expect(text(closed)).toMatch(/… 5 more lines \(.+ to expand\)/);

		group.setExpanded(true);
		const open = shot(group);
		expect(open.props).toMatchObject({ collapsed: false });
		expect(open.texts).toEqual([
			{ text: POSTS_A, lines: undefined },
			{ text: POSTS_B, lines: undefined },
		]);
		for (const line of [...POSTS_A.split("\n"), ...POSTS_B.split("\n")]) expect(open.rows).toContain(`  ${line}`);
		expect(text(open)).not.toContain("more lines");

		group.setExpanded(false);
		expect(text(shot(group))).not.toContain("#3 carol");
	});

	test("with previews off, opening the group shows every read's posts, and folding it shows the labels again", () => {
		const group = twoReads();
		group.setExpanded(true);
		const open = shot(group);
		expect(open.props).toMatchObject({ target: "2 reads", collapsible: true, collapsed: false });
		expect(open.sections).toEqual([LABEL_A, LABEL_B]);
		expect(open.texts.map(item => item.text)).toEqual([POSTS_A, POSTS_B]);
		expect(text(open)).toContain("answer posted");

		group.toggle("", true);
		const folded = shot(group);
		expect(folded.props).toMatchObject({ collapsible: false });
		expect(folded.sections).toEqual([]);
		expect(folded.texts.map(item => item.text)).toEqual([LABEL_A, LABEL_B]);
	});

	test("an opened single read shows its posts directly under the node", () => {
		const group = boardGroup();
		group.updateArgs(ARGS_B, "b");
		group.updateResult(RESULT_B, false, "b");
		group.setExpanded(true);
		const view = shot(group);
		expect(view.props).toMatchObject({ target: LABEL_B, collapsible: true, collapsed: false });
		expect(view.sections).toEqual([]);
		expect(view.texts).toEqual([{ text: POSTS_B, lines: undefined }]);
	});

	test("a pending read stays its label while opened and shows its posts once its result lands", () => {
		const group = boardGroup();
		group.updateArgs(ARGS_A, "a");
		group.setExpanded(true);
		expect(shot(group).texts).toEqual([]);
		expect(shot(group).rows).toEqual(["● Swarm(Reading swarm board)"]);
		group.updateResult(RESULT_A, false, "a");
		expect(shot(group).texts).toEqual([{ text: POSTS_A, lines: undefined }]);
		expect(text(shot(group))).toContain("#3 carol");
	});

	test("a refused read is an error row carrying its reason, alone or among others", () => {
		const group = boardGroup();
		group.updateArgs({ channel: "*" }, "a");
		group.updateResult(REFUSED, false, "a");
		const alone = shot(group);
		expect(alone.props).toMatchObject({ status: "error", tone: "error", target: "*" });
		expect(JSON.stringify(alone.props.meta)).toContain(REFUSAL);
		expect(alone.rows).toEqual(["● Swarm(Could not read all channels)", `  ${REFUSAL}`]);

		group.updateArgs(ARGS_B, "b");
		group.updateResult(RESULT_B, false, "b");
		const listed = shot(group);
		expect(listed.props).toMatchObject({ status: "error", target: "2 reads" });
		expect(listed.texts[0]!.text).toContain(REFUSAL);
	});

	test("draws no file link, even for a call with path arguments and links on", () => {
		const group = boardGroup(true);
		group.updateArgs({ since: 0, path: "/etc/passwd", file_path: "/tmp/other" }, "a");
		group.updateResult(RESULT_A, false, "a");
		group.updateArgs(ARGS_B, "b");
		group.updateResult(RESULT_B, false, "b");
		for (const view of [shot(group), shot(twoReads())]) {
			const json = JSON.stringify(view.tree);
			expect(json).not.toContain('"href"');
			expect(json).not.toContain("/etc/passwd");
			expect(view.painted.join("\n")).not.toContain("\x1b]8;");
		}
	});

	test("board links and terminal escapes in posts and labels never reach a row", () => {
		const hostile = "\x1b[?1049h\x1b[?1003h\x1b]8;;https://evil.example/\x07link\x1b]8;;\x07";
		const group = boardGroup(true);
		group.updateArgs({ channel: `x${hostile}` }, "a");
		group.updateResult(
			readResult([post(1, `a${hostile}`, `see ${BOARD} ${hostile}`), post(2, "b", "plain")], 2, 2),
			false,
			"a",
		);
		group.setExpanded(true);
		const view = shot(group);
		const native = JSON.stringify(view.tree);
		for (const bad of ["\\u001b", "evil.example", "swarm://"]) expect(native).not.toContain(bad);
		expect(native).toContain("[board]");
		const drawn = view.painted.join("\n").replace(/\x1b\[[0-9;]*m/g, "");
		for (const bad of ["\x1b", "evil.example", "swarm://"]) expect(drawn).not.toContain(bad);
		expect(drawn).toContain("link");
	});

	test("every painted row fits the width, previews folded and open", () => {
		const group = twoReads(true);
		for (const width of [80, 40]) {
			for (const row of shot(group, width).painted) expect(visibleWidth(row)).toBeLessThanOrEqual(width);
			group.setExpanded(true);
			for (const row of shot(group, width).painted) expect(visibleWidth(row)).toBeLessThanOrEqual(width);
			group.setExpanded(false);
		}
	});
});

describe("a transcript repair of board reads", () => {
	test("keeps unchanged reads and labels new and changed ones from their results", () => {
		const group = twoReads();
		const [first] = group.entries();
		group.beginRepair();
		group.updateArgs(ARGS_A, "a", first!.timestamp);
		group.updateResult(RESULT_A, false, "a");
		group.updateArgs(ARGS_B, "b");
		group.updateResult(REFUSED, false, "b");
		group.updateArgs(ARGS_B, "c");
		group.updateResult(RESULT_B, false, "c");
		expect(group.entries()).toHaveLength(2);
		group.finishRepair();

		const [a, b, c] = group.entries();
		expect(a).toBe(first);
		expect(a!.path).toBe(LABEL_A);
		expect(b).toMatchObject({ status: "error", contentText: expect.stringContaining(REFUSAL) });
		expect(c).toMatchObject({ status: "success", path: LABEL_B });
		expect(shot(group).props).toMatchObject({ name: "swarm_read", title: "Swarm read" });
	});
});

describe("ordinary read groups", () => {
	function fileReads(count: number): ReadGroup {
		const group = new ReadGroup();
		for (let index = 0; index < count; index++) {
			group.updateArgs({ path: `/abs/src/file${index}.ts` }, `r${index}`);
			group.updateResult(
				{
					content: [{ type: "text", text: "const x = 1;" }],
					details: { displayContent: { text: "const x = 1;", startLine: 1 } },
				},
				false,
				`r${index}`,
			);
		}
		return group;
	}

	test("keep the read name, the file names and linked file rows", () => {
		const group = fileReads(2);
		expect(group.toolName).toBe("read");
		const view = shot(group);
		expect(view.props).toMatchObject({
			name: "read",
			role: "omp.tool.read",
			title: "Read",
			target: "file0.ts, file1.ts",
		});
		expect(view.rows[0]).toContain("Read (2)");
		expect(text(view)).not.toContain("Swarm read");
		expect(JSON.stringify(view.tree)).toContain('"href"');
	});

	test("a single file still heads as a linked path", () => {
		const view = shot(fileReads(1));
		expect(view.props).toMatchObject({ targetKind: "path", target: "/abs/src/file0.ts" });
		expect(view.props.href).toBeDefined();
	});
});
