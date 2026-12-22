/**
 * The five swarm board tools as transcript tool blocks: the presenters draw the
 * results the tools really return (`src/swarm/tools/*`), through the real
 * `ToolCall`/`ToolBlock` and the `swarm` terminal look. Fixtures keep the
 * fields the runtime adds (`boardUri`, `time`, `mentions`, `agentId`, …) so
 * tolerance for fields the cards do not draw is exercised too.
 */
import { describe, expect, test } from "bun:test";
import { createRoot, isUiNode, type JSXNode, resolveChildren, type UiNode } from "@oh-my-pi/pi-tui";
import { paintNode, staticEnvironment } from "@oh-my-pi/pi-tui/term/paint";
import { visibleWidth } from "@oh-my-pi/pi-tui/text/width";
import { loadThemeSync } from "@oh-my-pi/pi-tui/theme/loader";
import type { TspSpan, TspText } from "@oh-my-pi/pi-wire";
import "../../../src/ui/styles/tools";
import "../../../src/ui/tools";
import type { ToolProps } from "../../../src/ui/styles/tools/look";
import type { ToolResult, ToolView, ToolViewState } from "../../../src/ui/tools/contract";
import { toolPresenter } from "../../../src/ui/tools/registry";
import { type SwarmToolName, summarizeSwarmRead, swarmPresenters } from "../../../src/ui/tools/swarm";
import { ToolBlock, ToolCall } from "../../../src/ui/transcript/tool-block";

const env = staticEnvironment(loadThemeSync("dark"));
const BOARD = "swarm://swarm-0123456789abcdef0123456789abcdef";
const BOARD_ID = "swarm-0123456789abcdef0123456789abcdef";
const TOOL_NAMES: readonly SwarmToolName[] = ["swarm", "swarm_post", "swarm_read", "swarm_wait", "swarm_schedule"];
const LABELS: Record<SwarmToolName, string> = {
	swarm: "Swarm",
	swarm_post: "Swarm post",
	swarm_read: "Swarm read",
	swarm_wait: "Swarm wait",
	swarm_schedule: "Swarm schedule",
};

function plain(value: TspText | undefined): string {
	return typeof value === "string" ? value : (value ?? []).map(part => part.t).join("");
}

function toolResult(details: unknown, content: unknown = details, isError = false): ToolResult {
	return { content: [{ type: "text", text: JSON.stringify(content) }], details, isError };
}

type Decorate = (value: string) => string;

function member(name: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		name,
		agentId: `Member-${name}`,
		sessionFile: null,
		model: "mock/parent",
		role: "worker",
		wakeMode: null,
		lastReadSeq: 0,
		channels: [],
		workspace: "inherit",
		killed: false,
		state: "working",
		unread: 0,
		...overrides,
	};
}

function post(seq: number, agent: string, text: string, overrides: Record<string, unknown> = {}) {
	return { seq, agent, text, time: "2026-03-01T10:00:00.000Z", mentions: [], all: false, ...overrides };
}

function task(id: string, owner: string, overrides: Record<string, unknown> = {}) {
	return {
		id,
		swarmId: BOARD_ID,
		agentId: `Member-${owner}`,
		owner,
		cron: "*/3 * * * *",
		prompt: "Check the board",
		daemon: true,
		nextFire: "2026-03-01T10:03:00.000Z",
		running: false,
		...overrides,
	};
}

interface Case {
	readonly name: string;
	readonly tool: SwarmToolName;
	readonly args: Record<string, unknown>;
	readonly result: ToolResult;
}

/** One case per result shape the tools produce; `d` rewrites every string field a card can draw. */
function buildCases(d: Decorate): Case[] {
	const snapshot = {
		id: BOARD_ID,
		title: d("Parser swarm"),
		head: 5,
		boardUri: BOARD,
		members: [
			member(d("coordinator"), { role: "coordinator", model: d("anthropic/claude-sonnet-5-5") }),
			member(d("parse-1"), { state: "waiting", unread: 2 }),
			member(d("parse-2"), { state: "stopped", error: d("quota") }),
			member(d("old"), { state: "killed", killed: true }),
		],
	};
	const postResult = {
		post: post(6, d("coordinator"), d("@parse-1 take the lexer\n  keep indent"), { channel: d("parser") }),
		receipts: [
			{ name: d("parse-1"), to: "Member-parse-1", outcome: "woken" },
			{ name: d("parse-2"), to: "Member-parse-2", outcome: "failed", error: d("Member parse-2 is killed") },
		],
		head: 6,
		lastReadSeq: 0,
		boardUri: BOARD,
	};
	const readResult = {
		messages: [
			post(11, d("coordinator"), d("@alice go")),
			post(12, d("alice"), d("lexer merged"), { channel: d("parser") }),
		],
		lastReadSeq: 12,
		head: 14,
		boardUri: BOARD,
	};
	const listed = [task("task-1", d("monitor")), task("task-2", d("narrator"), { daemon: false, running: true })];
	const refusal = (tool: SwarmToolName, args: Record<string, unknown>, message: string): Case => ({
		name: `${tool} refusal`,
		tool,
		args,
		result: toolResult({ boardUri: BOARD, error: message }, { error: message, boardUri: BOARD }, true),
	});
	return [
		{
			name: "swarm status",
			tool: "swarm",
			args: { action: "status" },
			result: toolResult({ action: "status", result: snapshot }, snapshot),
		},
		{
			name: "swarm add",
			tool: "swarm",
			args: { action: "add", name: d("parse"), n: 2, model: d("mock/x") },
			result: toolResult({ action: "add", result: { ...snapshot, added: [d("parse-1"), d("parse-2")] } }),
		},
		refusal("swarm", { action: "kill", name: "ghost" }, d("Unknown swarm member or group: ghost")),
		{
			name: "swarm_post",
			tool: "swarm_post",
			args: { text: d("@parse-1 take the lexer\n  keep indent"), channel: d("parser") },
			result: toolResult({ boardUri: BOARD, result: postResult }, postResult),
		},
		{
			name: "swarm_read messages",
			tool: "swarm_read",
			args: { since: 10 },
			result: toolResult({ boardUri: BOARD, status: false, result: readResult }, readResult),
		},
		{
			name: "swarm_read status",
			tool: "swarm_read",
			args: { status: true },
			// status:true returns the Markdown roster as text and the snapshot in details.
			result: {
				content: [{ type: "text", text: `# Swarm ${d("Parser swarm")} (${BOARD_ID})\nBoard: ${BOARD}` }],
				details: { boardUri: BOARD, status: true, snapshot },
			},
		},
		refusal("swarm_read", { channel: "*" }, d("All-channel reads require a coordinator, narrator or monitor")),
		{
			name: "swarm_wait result",
			tool: "swarm_wait",
			args: { since: 3, mentionsOnly: true },
			result: toolResult({ boardUri: BOARD, result: { ...readResult, interrupted: true } }),
		},
		{
			name: "swarm_schedule list",
			tool: "swarm_schedule",
			args: { action: "list" },
			result: toolResult({ action: "list", result: { boardUri: BOARD, tasks: listed } }),
		},
		{
			name: "swarm_schedule kill",
			tool: "swarm_schedule",
			args: { action: "kill", id: d("task-1") },
			result: toolResult({ action: "kill", result: { boardUri: BOARD, id: "task-1" } }),
		},
	];
}

const CASES = buildCases(value => value);

function caseNamed(name: string, cases: readonly Case[] = CASES): Case {
	const found = cases.find(item => item.name === name);
	if (!found) throw new Error(`No case named ${name}`);
	return found;
}

/** A call through its lifecycle on a fixed clock. */
function swarmCall(
	tool: SwarmToolName,
	args: unknown,
	steps: { started?: boolean; result?: ToolResult; partial?: boolean; expanded?: boolean; sealed?: boolean } = {},
): ToolCall {
	let clock = 1_000;
	const call = new ToolCall({ id: "call-1", name: tool, args, now: () => clock });
	call.setArgsComplete();
	if (steps.started || steps.result) call.setExecutionStarted();
	clock += 2_500;
	if (steps.result) call.updateResult(steps.result, steps.partial === true);
	if (steps.expanded) call.setExpanded(true);
	if (steps.sealed) call.seal();
	return call;
}

interface Shot {
	readonly props: ToolProps;
	/** Body text nodes' text, in order (what a native host draws). */
	readonly body: readonly string[];
	/** Painted terminal rows with their styling. */
	readonly painted: readonly string[];
	/** Painted rows without styling or right padding. */
	readonly rows: readonly string[];
}

/** The transcript block of `call`: its `tool` node props, native body and painted rows. */
function shot(call: ToolCall, width = 100, now?: number): Shot {
	return createRoot(dispose => {
		try {
			const node = ToolBlock({ call });
			if (!isUiNode(node)) throw new Error("Expected a transcript tool node");
			if (now !== undefined) env.setNow(now);
			const body = node
				.children()
				.filter(child => child.kind === "text")
				.map(child => {
					const props = child.props() as { text?: string; spans?: readonly TspSpan[] };
					return props.text ?? plain(props.spans);
				});
			const painted = paintNode(env, node, width).rows;
			return {
				props: node.props() as ToolProps,
				body,
				painted,
				rows: painted.map(row => Bun.stripANSI(row).trimEnd()),
			};
		} finally {
			dispose();
		}
	});
}

const text = (value: Shot): string => value.rows.join("\n");
const metaOf = (value: Shot): string[] => (value.props.meta ?? []).map(plain);

const STATE: ToolViewState = { expanded: false, isPartial: false, argsComplete: true, executionStarted: true };

/** A presenter's view of a result, outside any block (for data no tool returns). */
function resultView(tool: SwarmToolName, result: ToolResult, args: unknown, state: ToolViewState = STATE): ToolView {
	const view = swarmPresenters[tool].result?.(result, state, args);
	if (!view) throw new Error("The presenter returned no view");
	return view;
}

function viewTexts(view: ToolView): string[] {
	return createRoot(dispose => {
		try {
			const nodes = resolveChildren(view.body as JSXNode)() as readonly UiNode[];
			return nodes.map(node => plain((node.props() as { spans?: readonly TspSpan[] }).spans));
		} finally {
			dispose();
		}
	});
}

describe("registry", () => {
	test("each board tool has its own presenter under its wire name, not the generic card", () => {
		for (const name of TOOL_NAMES) expect(toolPresenter(name), name).toBe(swarmPresenters[name]);
		const shown = TOOL_NAMES.map(name => shot(swarmCall(name, {})));
		expect(shown.map(item => plain(item.props.title))).toEqual(TOOL_NAMES.map(name => LABELS[name]));
		for (const item of shown) expect(item.props.frame).toBe("inline");
	});
});

describe("results", () => {
	test("the roster heads with the swarm title, cursor and counts, and folds to one line", () => {
		const status = caseNamed("swarm status");
		const card = shot(swarmCall("swarm", status.args, { result: status.result }));
		expect(card.props).toMatchObject({ title: "Swarm", target: "Parser swarm", status: "done" });
		expect(metaOf(card)).toEqual(["#5", "4 members"]);
		expect(card.body).toEqual([
			"coordinator · working · anthropic/claude-sonnet-5-5",
			"parse-1 · waiting · mock/parent · 2 unread",
			"parse-2 · stopped · mock/parent · quota",
			"old · killed · mock/parent",
		]);
		expect(card.rows).toEqual([
			expect.stringMatching(/^● Swarm\(Read swarm status \(board #5\)\) \(.+ to expand\)$/),
		]);

		const full = shot(swarmCall("swarm", status.args, { result: status.result, expanded: true }));
		expect(full.rows[0]).toBe("● Swarm(Read swarm status (board #5))");
		expect(full.rows[1]).toBe("  #5 · 4 members");
		expect(full.rows).toContain("  old · killed · mock/parent");
	});

	test("the folded line says what each call is doing, did, or could not do", () => {
		const line = (tool: SwarmToolName, args: unknown, result?: ToolResult): string | undefined =>
			shot(swarmCall(tool, args, result ? { result } : { started: true }), 200).rows[0]?.replace(
				/ \(\S+ to expand\)$/,
				"",
			);
		const roster = { title: "T", head: 5, members: [] };
		const did = (action: string, args: object, extra: object = {}): string | undefined =>
			line("swarm", { action, ...args }, toolResult({ action, result: { ...roster, ...extra } }));

		expect(line("swarm", { action: "add", name: "lexer" })).toBe("● Swarm(Spawning worker @lexer)");
		expect(did("add", { name: "lexer", role: "reviewer" }, { added: ["lexer"] })).toBe(
			"● Swarm(Spawned reviewer @lexer)",
		);
		expect(did("add", { name: "p", n: 2 }, { added: ["p-1", "p-2"] })).toBe("● Swarm(Spawned 2 workers @p-1, @p-2)");
		expect(did("title", { title: "Parser swarm" })).toBe('● Swarm(Titled swarm "Parser swarm")');
		expect(did("models", {}, { models: [{ model: "a/b", name: "B" }] })).toBe("● Swarm(Listed swarm models)");
		expect(did("kill", { name: "lexer" }, { killed: ["lexer"] })).toBe("● Swarm(Stopped @lexer)");
		expect(did("model", { name: "lexer", model: "x/fast:high" })).toBe("● Swarm(Switched @lexer to fast (High))");
		expect(did("channel", { op: "subscribe", channel: "ui", name: "bob" })).toBe("● Swarm(Added @bob to #ui)");

		const refused = caseNamed("swarm refusal");
		expect(shot(swarmCall("swarm", refused.args, { result: refused.result })).rows).toEqual([
			"● Swarm(Could not stop @ghost)",
			"  Unknown swarm member or group: ghost",
		]);
		const read = caseNamed("swarm_read messages");
		expect(line("swarm_read", { channel: "parser" }, read.result)).toBe(
			"● Swarm(Read 2 posts in #parser (board #14))",
		);
		expect(line("swarm_wait", { mentionsOnly: false })).toBe("● Swarm(Waiting for a new post)");
		const posted = caseNamed("swarm_post");
		expect(line("swarm_post", posted.args, posted.result)).toBe(
			"● Swarm(Posted #6, not delivered to @parse-2: @parse-1 take the lexer keep indent)",
		);
		const listed = caseNamed("swarm_schedule list");
		expect(line("swarm_schedule", listed.args, listed.result)).toBe("● Swarm(Listed 2 scheduled check-ins)");
	});

	test("an add call names its members and model; its result the members added", () => {
		const add = caseNamed("swarm add");
		const call = shot(swarmCall("swarm", add.args));
		expect(call.props.target).toBe("add parse");
		expect(metaOf(call)).toEqual(["mock/x", "2 members"]);
		expect(metaOf(shot(swarmCall("swarm", add.args, { result: add.result })))).toEqual([
			"#5",
			"4 members",
			"added parse-1, parse-2",
		]);
	});

	test("a post shows its sequence, channel, recipients and a failed delivery", () => {
		const posted = caseNamed("swarm_post");
		const call = shot(swarmCall("swarm_post", posted.args));
		expect(call.props.target).toBe("parser");
		expect(call.body).toEqual(["@parse-1 take the lexer\n  keep indent"]);
		expect(shot(swarmCall("swarm_post", { text: "hello" })).props.target).toBe("main");

		const card = shot(swarmCall("swarm_post", posted.args, { result: posted.result }));
		expect(card.props).toMatchObject({ target: "#6 coordinator", note: "delivery failed" });
		expect(metaOf(card)).toEqual(["parser", "2 recipients"]);
		expect(card.body).toEqual([
			"@parse-1 take the lexer\n  keep indent",
			"parse-1 · woken",
			"parse-2 · failed · Member parse-2 is killed",
		]);
		expect(text(card)).not.toContain("Member parse-2 is killed");
	});

	test("a read states the cursor and counts over each post with its #seq; a status read shows the roster", () => {
		const read = caseNamed("swarm_read messages");
		expect(shot(swarmCall("swarm_read", { channel: "parser", since: 7 })).props).toMatchObject({
			target: "parser",
			meta: ["after #7"],
		});
		const card = shot(swarmCall("swarm_read", read.args, { result: read.result, expanded: true }));
		expect(card.props.target).toBe("main");
		expect(metaOf(card)).toEqual(["2 posts", "read #12", "head #14"]);
		expect(card.body).toEqual(["#11 coordinator\n@alice go", "#12 alice · parser\nlexer merged"]);
		expect(card.rows).toContain("  #12 alice · parser");
		expect(card.rows).toContain("  lexer merged");

		const roster = caseNamed("swarm_read status");
		expect(shot(swarmCall("swarm_read", roster.args)).props.target).toBe("members");
		expect(shot(swarmCall("swarm_read", roster.args, { result: roster.result })).props.target).toBe("Parser swarm");
	});

	test("schedules list owner, cron, next fire and flags; a kill confirms its id", () => {
		const list = caseNamed("swarm_schedule list");
		const card = shot(swarmCall("swarm_schedule", list.args, { result: list.result }));
		expect(metaOf(card)).toEqual(["2 schedules"]);
		expect(card.body).toEqual([
			"monitor · */3 * * * * · next 2026-03-01T10:03:00.000Z · daemon\ntask-1",
			"narrator · */3 * * * * · next 2026-03-01T10:03:00.000Z · running\ntask-2",
		]);
		const kill = caseNamed("swarm_schedule kill");
		expect(shot(swarmCall("swarm_schedule", kill.args)).props.target).toBe("kill task-1");
		const killed = shot(swarmCall("swarm_schedule", kill.args, { result: kill.result }));
		expect(killed.props.target).toBe("killed task-1");
		expect(killed.body).toEqual([]);
	});

	test("one of a thing is singular, none is plural", () => {
		const one = { messages: [post(3, "alice", "only post")], lastReadSeq: 3, head: 3, boardUri: BOARD };
		const none = { ...one, messages: [] };
		expect(metaOf(shot(swarmCall("swarm_read", {}, { result: toolResult({ result: one }) })))).toEqual([
			"1 post",
			"read #3",
			"head #3",
		]);
		expect(metaOf(shot(swarmCall("swarm_wait", {}, { result: toolResult({ result: none }) })))[0]).toBe("0 posts");
		expect(metaOf(shot(swarmCall("swarm", { action: "add", name: "w", tasks: ["only"] })))).toEqual(["1 member"]);
		const painted = text(shot(swarmCall("swarm_read", {}, { result: toolResult({ result: one }) })));
		expect(painted).toContain("Read 1 post (board #3)");
	});
});

describe("refusals and failures", () => {
	test("every refusal is an error card carrying its reason", () => {
		for (const refusal of CASES.filter(item => item.name.endsWith("refusal"))) {
			const card = shot(swarmCall(refusal.tool, refusal.args, { result: refusal.result }));
			const reason = JSON.parse(refusal.result.content[0]!.text!).error as string;
			expect(card.props, refusal.name).toMatchObject({ status: "error", tone: "error" });
			expect(card.body, refusal.name).toEqual([reason]);
			expect(text(card), refusal.name).toContain(reason.slice(0, 30));
		}
	});

	test("a refusal read from the content alone, without isError or details, still draws as an error", () => {
		const view = resultView("swarm_read", toolResult(undefined, { error: "Swarm is disabled in settings" }), {
			status: true,
		});
		expect(view.tone).toBe("error");
		expect(viewTexts(view)).toEqual(["Swarm is disabled in settings"]);
	});

	test("an isError result without structure shows its plain text; a runaway message is capped", () => {
		const hard = shot(
			swarmCall(
				"swarm_post",
				{ text: "x" },
				{ result: { content: [{ type: "text", text: "Tool failed hard" }], isError: true } },
			),
		);
		expect(hard.body).toEqual(["Tool failed hard"]);

		const message = "boom ".repeat(5_000);
		const runaway = shot(
			swarmCall("swarm_post", { text: "x" }, { result: toolResult({ error: message }, { error: message }, true) }),
		);
		expect(runaway.body[0]).toHaveLength(4_096);
		expect(runaway.rows).toEqual([expect.stringMatching(/ to expand\)$/), expect.stringMatching(/^ {2}boom .*…$/)]);
	});
});

describe("board links and escapes", () => {
	const hasBoardLink = (value: string): boolean => value.includes("swarm://") || value.includes(BOARD_ID);

	test("board links never reach the head, the native body or the painted card", () => {
		for (const item of CASES) {
			for (const expanded of [false, true]) {
				const card = shot(swarmCall(item.tool, item.args, { result: item.result, expanded }));
				expect(
					hasBoardLink(JSON.stringify([card.props.target, card.props.meta, card.props.note, card.body])),
					item.name,
				).toBe(false);
				expect(hasBoardLink(text(card)), item.name).toBe(false);
			}
		}
	});

	test("every swarm URL in drawn text becomes [board], with its query and around brackets and quotes", () => {
		const result = {
			messages: [
				post(1, "coordinator", "Open swarm://swarm-abc?tab=members now"),
				post(2, "alice", "Also <swarm://swarm-abc> and (swarm://swarm-abc/x) and 'swarm://swarm-abc'"),
			],
			lastReadSeq: 2,
			head: 2,
		};
		const card = shot(swarmCall("swarm_read", { since: 0 }, { result: toolResult({ result }) }));
		expect(card.body).toEqual([
			"#1 coordinator\nOpen [board] now",
			"#2 alice\nAlso <[board]> and ([board]) and '[board]'",
		]);
		expect(shot(swarmCall("swarm_post", { text: "see swarm://swarm-abc" })).body).toEqual(["see [board]"]);
	});

	test("terminal escapes in tool data are dropped from head, body and paint, the words kept, the caller's data untouched", () => {
		const ESC = "\x1b";
		const hostile: Decorate = value =>
			`\x00${ESC}[?1049h${ESC}[?1003h${value}${ESC}]8;;https://evil.example/\x07link${ESC}]8;;\x07${ESC}[2J\x07`;
		for (const item of buildCases(hostile)) {
			const before = JSON.stringify([item.args, item.result]);
			const card = shot(swarmCall(item.tool, item.args, { result: item.result, expanded: true }));
			const call = shot(swarmCall(item.tool, item.args));
			const native = JSON.stringify([
				card.props.target,
				card.props.meta,
				card.props.note,
				card.body,
				call.props.target,
				call.body,
			]);
			for (const bad of ["\\u001b", "\\u0007", "\\u0000", "evil.example"])
				expect(native, item.name).not.toContain(bad);
			expect(native, item.name).toContain("link");
			const drawn = [...card.painted, ...call.painted].join("\n").replace(/\x1b\[[0-9;]*m/g, "");
			expect(drawn, item.name).not.toContain(ESC);
			expect(drawn, item.name).not.toContain("\x07");
			expect(drawn, item.name).not.toContain("evil.example");
			expect(JSON.stringify([item.args, item.result]), item.name).toBe(before);
		}
	});
});

describe("width", () => {
	test("every painted row fits 80 and 40 columns, collapsed and expanded, call and result", () => {
		const wide = "w".repeat(200);
		for (const item of [...CASES, ...buildCases(value => `${value}-${wide}`)]) {
			for (const width of [80, 40]) {
				for (const expanded of [false, true]) {
					for (const row of shot(swarmCall(item.tool, item.args, { result: item.result, expanded }), width)
						.painted)
						expect(visibleWidth(row), `${item.name} @${width}`).toBeLessThanOrEqual(width);
				}
				for (const row of shot(swarmCall(item.tool, item.args), width).painted)
					expect(visibleWidth(row), `${item.name} call @${width}`).toBeLessThanOrEqual(width);
			}
		}
	});

	test("a 500-member roster folds to its line and expands whole", () => {
		const big = {
			id: BOARD_ID,
			title: "Big",
			head: 9,
			members: Array.from({ length: 500 }, (_, i) => member(`worker-${i}`)),
		};
		const result = toolResult({ action: "status", result: big });
		const small = shot(swarmCall("swarm", { action: "status" }, { result }));
		expect(small.rows).toHaveLength(1);
		expect(small.body).toHaveLength(500);
		expect(shot(swarmCall("swarm", { action: "status" }, { result, expanded: true })).rows).toHaveLength(502);
	});
});

describe("malformed and unknown data", () => {
	const unusableDetails: unknown[] = [
		undefined,
		null,
		42,
		[],
		{},
		{ result: null },
		{ snapshot: "x" },
		{ result: { messages: [{ seq: -1, agent: "a", text: "t" }], head: 1, lastReadSeq: 1 } },
		{ result: { messages: [], head: 1.5, lastReadSeq: 0 } },
		{ snapshot: { title: "t", head: 1, members: [{ name: "a", state: "zombie", model: "m", role: "worker" }] } },
		{ snapshot: { title: "t", head: Number.MAX_SAFE_INTEGER + 1, members: [] } },
		{ result: { post: { seq: 1, agent: "a", text: "t" }, head: 1, lastReadSeq: 0, receipts: [{ name: "a" }] } },
		{ result: { boardUri: BOARD } },
		{ result: { id: "" } },
	];

	test("details no tool returns draw an unverified card under the tool's title, never an error", () => {
		for (const name of TOOL_NAMES) {
			for (const details of unusableDetails) {
				const label = `${name} ${JSON.stringify(details)}`;
				const card = shot(
					swarmCall(name, {}, { result: { content: [{ type: "text", text: "plain" }], details }, expanded: true }),
				);
				expect(card.props, label).toMatchObject({ title: LABELS[name], note: "unverified result", status: "done" });
				expect(card.props.tone, label).toBeUndefined();
				expect(card.body, label).toEqual(["The result format could not be validated."]);
				expect(text(card), label).toContain("unverified result");
			}
		}
	});

	test("schedule payloads need an id, a task or a task list", () => {
		for (const [payload, meta] of [
			[{ tasks: [] }, "0 schedules"],
			[{ id: "task-1" }, "0 schedules"],
			[{ id: "task-1", task: task("task-1", "monitor") }, "1 schedule"],
		] as const) {
			const view = resultView("swarm_schedule", toolResult({ result: payload }), { action: "list" });
			expect(view.head?.note).toBeUndefined();
			expect(view.head?.meta).toEqual([meta]);
		}
		for (const payload of [
			{},
			{ id: "" },
			{ tasks: "no" },
			{ task: { id: "t", cron: "*", nextFire: "x", daemon: true, running: false } },
		]) {
			expect(resultView("swarm_schedule", toolResult({ result: payload }), {}).head?.note).toBe("unverified result");
		}
	});

	test("arguments that match no schema draw the bare titled call", () => {
		for (const name of TOOL_NAMES) {
			for (const args of [undefined, null, "text", { since: -1 }, { since: "3" }, { text: 5 }, { tasks: [1] }]) {
				const card = shot(swarmCall(name, args));
				expect(plain(card.props.title), `${name} ${JSON.stringify(args)}`).toBe(LABELS[name]);
				expect(card.rows).toEqual([expect.stringMatching(/^● Swarm\(\S.*\)$/)]);
			}
		}
	});

	test("a partial result without a payload yet draws as the call", () => {
		for (const name of TOOL_NAMES) {
			const card = shot(
				swarmCall(name, { since: 1 }, { result: { content: [{ type: "text", text: "" }] }, partial: true }),
			);
			expect(card.props.note, name).not.toBe("unverified result");
			expect(card.body, name).not.toContain("The result format could not be validated.");
		}
	});
});

describe("a parked swarm_wait", () => {
	const args = { since: 3, mentionsOnly: true };

	test("is pending with no age, no clock and a still card however long it waits", () => {
		const queued = shot(swarmCall("swarm_wait", args));
		expect(queued.props).toMatchObject({ status: "pending", target: "after #3" });
		expect(queued.props.note).toBeUndefined();

		const wait = swarmCall("swarm_wait", args, { started: true });
		const parked = shot(wait, 100, 0);
		expect(parked.props).toMatchObject({ status: "pending", note: "parked", meta: ["mentions"] });
		expect(parked.props.age).toBeUndefined();
		expect(parked.props.took).toBeUndefined();
		expect(parked.props.term?.running).toBeUndefined();
		expect(parked.props.term?.startedAt).toBeUndefined();
		expect(parked.rows).toEqual(["● Swarm(Waiting for a mention)"]);
		expect(shot(wait, 100, 60_000).painted).toEqual(parked.painted);
		expect(parked.props.status).not.toBe(shot(swarmCall("swarm_read", { since: 3 }, { started: true })).props.status);
	});

	test("any other running board call keeps its age", () => {
		for (const name of TOOL_NAMES.filter(candidate => candidate !== "swarm_wait")) {
			const running = shot(swarmCall(name, { since: 1 }, { started: true }));
			expect(running.props.status, name).toBe("running");
			expect(typeof running.props.age, name).toBe("number");
			expect(running.props.note, name).toBeUndefined();
		}
	});

	test("a partial frame without a payload keeps it parked", () => {
		const card = shot(
			swarmCall("swarm_wait", args, { result: { content: [{ type: "text", text: "" }] }, partial: true }),
		);
		expect(card.props).toMatchObject({ status: "pending", note: "parked" });
		expect(card.props.age).toBeUndefined();
	});

	test("becomes an ordinary finished call once its result arrives", () => {
		const woke = caseNamed("swarm_wait result");
		const card = shot(swarmCall("swarm_wait", woke.args, { result: woke.result }));
		expect(card.props).toMatchObject({ status: "done", target: "after #3", note: "interrupted" });
		expect(metaOf(card)).toEqual(["2 posts", "read #12", "head #14"]);
		expect(card.props.took).toBe(2_500);
		expect(card.props.age).toBeUndefined();
		expect(card.body).toEqual(["#11 coordinator\n@alice go", "#12 alice · parser\nlexer merged"]);
		expect(text(card)).not.toContain("parked");
	});

	test("a refused wait is an error, and a wait the turn abandoned is cancelled", () => {
		const refused = shot(
			swarmCall("swarm_wait", args, {
				result: toolResult({ error: "Member parse-1 already has a pending swarm_wait" }, undefined, true),
			}),
		);
		expect(refused.props).toMatchObject({ status: "error", tone: "error" });
		expect(refused.props.note).toBeUndefined();

		const abandoned = shot(swarmCall("swarm_wait", args, { started: true, sealed: true }));
		expect(abandoned.props).toMatchObject({ status: "cancelled", note: "cancelled" });
		expect(abandoned.props.age).toBeUndefined();
		expect(text(abandoned)).not.toContain("parked");
	});
});

describe("summarizeSwarmRead", () => {
	test("labels a pending read from its arguments", () => {
		expect(summarizeSwarmRead({ since: 10 })).toEqual({
			label: "main · after #10",
			summary: "Reading swarm board",
			content: "",
			error: false,
		});
		expect(summarizeSwarmRead({ status: true }).label).toBe("members");
		expect(summarizeSwarmRead({ channel: "" }).label).toBe("Board");
	});

	test("labels a settled read with target · meta · note and carries its posts, refusal or unverified state", () => {
		const read = caseNamed("swarm_read messages");
		expect(summarizeSwarmRead(read.args, read.result)).toEqual({
			label: "main · 2 posts · read #12 · head #14",
			summary: "Read 2 posts (board #14)",
			content: "#11 coordinator\n@alice go\n#12 alice · parser\nlexer merged",
			error: false,
		});
		const refusal = caseNamed("swarm_read refusal");
		expect(summarizeSwarmRead(refusal.args, refusal.result)).toEqual({
			label: "*",
			summary: "Could not read all channels",
			content: "All-channel reads require a coordinator, narrator or monitor",
			error: true,
		});
		expect(summarizeSwarmRead({}, { content: [{ type: "text", text: "plain" }] })).toEqual({
			label: "main · unverified result",
			summary: "Read swarm board",
			content: "The result format could not be validated.",
			error: false,
		});
	});

	test("keeps board links and escapes out of the label and content", () => {
		const result = {
			messages: [post(1, "a", `see ${BOARD}\x1b[?1049h`), post(2, "b", "plain")],
			lastReadSeq: 2,
			head: 2,
		};
		const summary = summarizeSwarmRead({ channel: "x\x1b[2J" }, toolResult({ result }));
		expect(summary.label).toBe("x · 2 posts · read #2 · head #2");
		expect(summary.content).toBe("#1 a\nsee [board]\n#2 b\nplain");
	});
});
