/** @jsxImportSource @oh-my-pi/pi-tui */
/**
 * The swarm board as the terminal draws it: Roster, Posts, Message and Overview panes over one board.
 * Covers what each window size shows, which pane the keys move, following new posts, the member filter,
 * zoom, Esc backing out, the pointer, reopening as it was left, and text hygiene.
 */
import { beforeEach, describe, expect, it } from "bun:test";
import { setNativeRenderingForTest } from "@oh-my-pi/pi-tui";
import { visibleWidth } from "@oh-my-pi/pi-tui/text/width";
import type { SwarmBoardPost, SwarmBoardState } from "../../../../src/modes/view-model/overlays/swarm-board-types";
import {
	type Board,
	boardState,
	ENTER,
	ESCAPE,
	Harness,
	LEFT,
	manyPosts,
	member,
	overviewState,
	PLAN,
	plain,
	post,
	REEL_PATH,
	RIGHT,
	SHIFT_TAB,
	TAB,
	TABS,
	VIEW,
	withPost,
} from "./swarm-board-harness";

beforeEach(() => setNativeRenderingForTest(false));

/** The board's rows as plain text. */
function screen(board: Board, width = 100): string[] {
	return board.paint(width).map(line => plain(line).trimEnd());
}

/** The pane headings on screen, first word of each. */
function panes(board: Board): string[] {
	return screen(board).flatMap(line => /^(Overview|Roster|Posts|Message|Member) ·/.exec(line)?.[1] ?? []);
}

/** The rows under the heading `name`, up to the next rule. */
function pane(board: Board, name: string, width = 100): string[] {
	const lines = screen(board, width);
	const start = lines.findIndex(line => line.startsWith(name));
	if (start < 0) throw new Error(`no ${name} pane on screen:\n${lines.join("\n")}`);
	const end = lines.findIndex((line, index) => index > start && /^[─-]{20,}$/.test(line));
	return lines.slice(start + 1, end).filter(line => line !== "");
}

/** The feed's selected row. */
function selected(board: Board): string | undefined {
	return pane(board, "Posts").find(line => line.startsWith("> "));
}

const status = (board: Board): string => screen(board).at(-2) ?? "";
const hints = (board: Board, width = 200): string => screen(board, width).at(-1) ?? "";

/** Posts with their addressees, as the store records them. */
const CHAT: SwarmBoardPost[] = [
	{ ...post(1, "coordinator", "@alice Draft the parser."), mentions: ["alice"], kind: "brief" },
	{ ...post(2, "coordinator", "@bob Review the overlay."), mentions: ["bob"], kind: "brief" },
	{ ...post(3, "alice", "@bob Parser draft is **ready**.\n\n- one\n- two"), mentions: ["bob"] },
	post(4, "bob", "Reading it now."),
	{ ...post(5, "coordinator", "Status please."), all: true },
];
const chat = (overrides: Partial<SwarmBoardState> = {}): SwarmBoardState =>
	boardState({ posts: CHAT, head: CHAT.length, ...overrides });

describe("layout", () => {
	for (const tab of TABS) {
		for (const [columns, rows] of [
			[80, 24],
			[80, 6],
			[40, 12],
			[8, 6],
			[7, 24],
			[3, 1],
			[0, 0],
			[0, 10],
			[120, 36],
			[225, 56],
		] as const) {
			it(`${tab} fills ${columns}x${rows} and stays inside it`, () => {
				const harness = new Harness(
					overviewState({ posts: [...manyPosts(40), post(41, "bob", "界".repeat(300))], head: 41 }),
				);
				harness.rows.set(rows);
				const lines = harness.open({ initialTab: tab }).paint(columns);
				expect(lines.length).toBeLessThanOrEqual(rows);
				for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(columns);
				if (columns >= 8 && rows >= 6) expect(lines).toHaveLength(rows);
			});
		}
	}

	it("stacks the roster, the feed and the selected message, newest post selected", () => {
		const board = new Harness(chat()).open();
		expect(screen(board)[0]).toBe('Swarm board "Native swarm" · 5 posts · [follow: on]');
		expect(panes(board)).toEqual(["Roster", "Posts", "Message"]);
		expect(pane(board, "Roster").map(line => line.trim().split(/\s+/).slice(1, 4))).toEqual([
			["coordinator", "●", "working"],
			["alice", "●", "working"],
			["bob", "○", "waiting"],
		]);
		expect(selected(board)).toContain("#5");
		expect(pane(board, "Message")).toEqual(["  Status please."]);
		expect(status(board)).toMatch(/^Post 5\/5 \(seq #5 by coordinator at \d\d:\d\d:\d\d, .+\)$/);
	});

	it("adds the Overview to tall windows once there is a plan", () => {
		const harness = new Harness(
			chat({ plan: PLAN, posts: [...CHAT.slice(0, 4), post(5, "bob", "Overlay reviewed [done]")] }),
		);
		const board = harness.open();
		expect(panes(board)).toEqual(["Roster", "Posts", "Message"]);
		harness.rows.set(34);
		expect(panes(board)).toEqual(["Overview", "Roster", "Posts", "Message"]);
		expect(screen(board).find(line => line.startsWith("Overview"))).toBe("Overview · 1 of 2 tasks done");
		expect(pane(board, "Overview")[1]).toMatch(/● Board work\s+working: alice/);
	});

	it("names the model once when every live member shares it, and per member when they differ", () => {
		const members = [member("alice", { model: "x/fast:high" }), member("bob", { model: "x/fast:high" })];
		const roster = (state: SwarmBoardState): string => {
			const lines = screen(new Harness(state).open());
			return lines.slice(lines.findIndex(line => line.startsWith("Roster"))).join("\n");
		};
		const shared = roster(chat({ members }));
		expect(shared).toContain("2 members, 2 waiting · all on fast (High)");
		const mixed = roster(chat({ members: [members[0]!, member("bob", { model: "y/deep" })] }));
		expect(mixed).not.toContain("all on");
		expect(mixed).toMatch(/alice .*fast \(High\)/);
		expect(mixed).toMatch(/bob .*deep/);
	});

	it("says what to do when the session has no swarm", () => {
		const harness = new Harness({ id: "", title: "", head: 0, members: [], posts: [] });
		const text = screen(harness.open()).join("\n");
		expect(text).toContain("no swarm yet");
		expect(text).toContain("Type /swarm and a task");
	});

	it("keeps the last board on screen under a read error", () => {
		const board = new Harness(chat({ error: "disk gone" })).open();
		expect(status(board)).toBe("Could not read the board, showing the last copy: disk gone");
		expect(selected(board)).toContain("#5");
	});
});

describe("panes and keys", () => {
	it("moves the selection of the pane Tab gave the keys to", () => {
		const board = new Harness(chat()).open();
		board.press("k");
		expect(selected(board)).toContain("#4");
		board.press(SHIFT_TAB);
		board.press("j");
		expect(status(board)).toBe("Member 2/3: alice (working)");
		expect(panes(board)).toEqual(["Roster", "Posts", "Member"]);
		board.press(TAB);
		expect(selected(board)).toContain("#4");
	});

	it("scrolls the feed to its first and last post", () => {
		const board = new Harness(boardState({ posts: manyPosts(200), head: 200 })).open();
		board.press("g");
		expect(selected(board)).toMatch(/^> #1\s/);
		board.press("G");
		expect(selected(board)).toMatch(/^> #200\s/);
		board.press("\x1b[5~");
		expect(selected(board)).not.toMatch(/#200/);
	});

	it("scrolls a long message with the keys while the post stays selected", () => {
		const long = Array.from({ length: 40 }, (_, index) => `- item ${index}`).join("\n");
		const board = new Harness(boardState({ posts: [post(1, "alice", long)], head: 1 })).open();
		expect(pane(board, "Message").join("\n")).toContain("item 0");
		board.press(TAB);
		board.press("G");
		expect(pane(board, "Message").join("\n")).toContain("item 39");
		expect(status(board)).toContain("Post 1/1");
	});

	it("hides and shows the message with Enter, giving its rows to the feed", () => {
		const board = new Harness(boardState({ posts: manyPosts(40), head: 40 })).open();
		const before = pane(board, "Posts").length;
		expect(hints(board)).toContain("enter hide message");
		board.press(ENTER);
		expect(panes(board)).toEqual(["Roster", "Posts"]);
		expect(pane(board, "Posts").length).toBeGreaterThan(before);
		expect(hints(board)).toContain("enter show message");
	});

	it("unfolds the selected post in the feed with Space", () => {
		const board = new Harness(chat()).open();
		board.press("[");
		board.press("[");
		expect(selected(board)).toContain("Parser draft is **ready**. - one - two");
		board.press(" ");
		expect(pane(board, "Posts").filter(line => /^\s+- (one|two)$/.test(line))).toHaveLength(2);
		board.press(" ");
		expect(selected(board)).toContain("- one - two");
	});

	it("opens the conversation of the selected post's author, or of the roster's member", () => {
		const harness = new Harness(chat());
		const board = harness.open();
		board.press("k");
		board.press("o");
		board.press(SHIFT_TAB);
		board.press("o");
		expect(harness.navigations.map(action => action.target)).toEqual(["bob", "coordinator"]);
	});

	it("refreshes on r and leaves unknown keys to the host", () => {
		const harness = new Harness();
		const board = harness.open();
		expect(board.press("r")).toBe(true);
		expect(harness.refreshes).toBe(1);
		expect(board.press("x")).toBe(false);
	});
});

describe("following", () => {
	it("moves to each new post until the selection leaves the end, then counts them", () => {
		const harness = new Harness(chat());
		const board = harness.open();
		harness.publish(withPost(harness.state, post(6, "alice", "Sixth.")));
		expect(selected(board)).toContain("#6");

		board.press("k");
		expect(screen(board)[0]).toContain("[follow: off]");
		harness.publish(withPost(harness.state, post(7, "bob", "Seventh.")));
		harness.publish(withPost(harness.state, post(8, "bob", "Eighth.")));
		expect(selected(board)).toContain("#5");
		expect(screen(board)[0]).toContain("latest #8");
		expect(screen(board).find(line => line.startsWith("Posts"))).toContain("2 new");

		board.press("f");
		expect(screen(board)[0]).toContain("[follow: on]");
		expect(selected(board)).toContain("#8");
	});

	it("opens on the first post after the cursor a link names", () => {
		const board = new Harness(chat()).open({ since: 2 });
		expect(selected(board)).toContain("#3");
		board.handle.showSince("board", 3);
		expect(selected(board)).toContain("#4");
	});
});

describe("filter", () => {
	it("lists one member's posts and those addressing it, and goes back to where it was", () => {
		const board = new Harness(chat()).open();
		board.press("k");
		board.press("p");
		expect(pane(board, "Posts").map(line => /#\d+/.exec(line)?.[0])).toEqual(["#2", "#3", "#4", "#5"]);
		expect(screen(board).find(line => line.startsWith("Posts"))).toContain("4 of 5 by or to bob");
		// Filtering neither follows nor loses the post it was set on.
		expect(screen(board)[0]).toContain("[follow: off]");
		expect(selected(board)).toContain("#4");
		board.press(ESCAPE);
		expect(pane(board, "Posts")).toHaveLength(5);
		expect(selected(board)).toContain("#4");
	});

	it("offers the way back when a member has no posts", () => {
		const members = [member("alice"), member("quiet")];
		const board = new Harness(boardState({ members, posts: [post(1, "alice", "Hello.")], head: 1 })).open();
		board.press(SHIFT_TAB);
		board.press("G");
		board.press("p");
		expect(pane(board, "Posts")).toEqual(["  No posts by or to quiet yet · esc to show all"]);
	});
});

describe("Esc", () => {
	it("backs out of the zoom, then the filter, then the board", () => {
		const harness = new Harness(chat());
		const board = harness.open();
		board.press("p");
		board.press("z");
		expect(panes(board)).toEqual(["Posts"]);
		board.press(ESCAPE);
		expect(panes(board)).toEqual(["Roster", "Posts", "Message"]);
		expect(harness.closes).toBe(0);
		board.press(ESCAPE);
		expect(pane(board, "Posts")).toHaveLength(5);
		expect(harness.closes).toBe(0);
		board.press(ESCAPE);
		expect(harness.closes).toBe(1);
	});

	it("leaves a board opened on its Overview at once", () => {
		const harness = new Harness(overviewState());
		harness.open({ initialTab: "overview" }).press(ESCAPE);
		expect(harness.closes).toBe(1);
	});
});

describe("Overview", () => {
	it("runs the chosen action of the selected row, a citation selecting its post", () => {
		const harness = new Harness(overviewState());
		harness.rows.set(80);
		const board = harness.open({ initialTab: "overview" });
		while (!screen(board).some(line => line.startsWith("> Decide scope"))) board.press("j");
		expect(screen(board).join("\n")).toContain("[Open coordinator]");
		board.press(ENTER);
		expect(harness.navigations.map(action => action.target)).toEqual(["coordinator"]);
		board.press(RIGHT);
		expect(screen(board).join("\n")).toContain("[#2]");
		board.press(RIGHT);
		board.press(LEFT);
		board.press(ENTER);
		expect(selected(board)).toContain("#2");
		expect(harness.navigations).toHaveLength(1);
	});

	it("opens a file the narrator lists and the custom page while there is one", () => {
		const harness = new Harness(overviewState({ customPageRevision: "page-v1" }));
		let pages = 0;
		const board = harness.open({ initialTab: "overview", onCustomPage: () => pages++ });
		expect(hints(board)).toContain("o custom page");
		board.press("o");
		expect(pages).toBe(1);
		board.press("G");
		board.press("k");
		board.press(ENTER);
		expect(harness.navigations).toEqual([{ type: "file", target: REEL_PATH, label: "Open frame" }]);
		harness.publish(overviewState());
		expect(hints(board)).not.toContain("custom page");
	});

	it("says when the narrator's last update was rejected, beside the last good one", () => {
		const harness = new Harness(overviewState({ viewError: "headline must be non-blank" }));
		harness.rows.set(40);
		const board = harness.open();
		expect(screen(board).find(line => line.startsWith("Overview"))).toContain("last update rejected");
		expect(pane(board, "Overview")[0]).toContain("Ship the board");
		board.handle.showTab("overview");
		expect(screen(board).join("\n")).toContain("headline must be non-blank");
	});
});

describe("pointer", () => {
	it("selects a clicked post, unfolds it on a second click and opens a member the same way", () => {
		const harness = new Harness(chat());
		const board = harness.open();
		board.pointer(board.lineOf("#3  "), 10, "left");
		expect(selected(board)).toContain("#3");
		board.pointer(board.lineOf("#3  "), 10, "left");
		expect(pane(board, "Posts").some(line => /^\s+- one$/.test(line))).toBe(true);

		const alice = board.lineOf("alice", 80);
		board.pointer(alice, 6, "left");
		expect(status(board)).toContain("alice");
		board.pointer(alice, 6, "left");
		expect(harness.navigations.map(action => action.target)).toEqual(["alice"]);
	});

	it("scrolls the pane under the wheel without moving its selection", () => {
		const board = new Harness(boardState({ posts: manyPosts(40), head: 40 })).open();
		const row = board.lineOf("#40", 80);
		expect(board.pointer(row, 10, "wheel-up")).toBe(true);
		expect(pane(board, "Posts", 80).join("\n")).not.toContain("#40");
		expect(status(board)).toContain("Post 40/40");
	});
});

describe("reopening", () => {
	it("comes back with the pane, filter, selection and zoom it was left with", () => {
		const harness = new Harness(chat());
		const left = harness.open();
		left.press("k");
		left.press("p");
		left.press("[");
		left.press("z");
		const before = screen(left);
		expect(screen(harness.open({ view: left.handle.view() }))).toEqual(before);
	});
});

describe("text hygiene", () => {
	it("draws no escape or control character from the board's files", () => {
		const bad = "\x1b]8;;http://evil.example\x07link\x1b]8;;\x07\x1b[2J\x00";
		const state = overviewState({
			title: `Title${bad}`,
			members: [member("alice", { error: `quota${bad}`, model: `m${bad}` })],
			posts: [post(1, "alice", `hello ${bad} end`, `ch${bad}`)],
			head: 1,
			view: { ...VIEW, goal: { title: `Goal${bad}`, line: `Line${bad}` } },
			viewError: `bad${bad} view`,
			error: `read${bad}`,
		});
		for (const tab of TABS) {
			for (const [columns, rows] of [
				[100, 60],
				[80, 24],
				[20, 8],
				[7, 24],
			] as const) {
				const harness = new Harness(state);
				harness.rows.set(rows);
				for (const line of harness.open({ initialTab: tab }).paint(columns))
					expect(line).not.toMatch(/\x1b\]|\x1b\[2J|[\x00\x07\x08\x7f]|evil\.example/);
			}
		}
	});
});
