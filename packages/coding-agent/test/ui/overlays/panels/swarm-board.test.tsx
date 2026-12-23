/** @jsxImportSource @oh-my-pi/pi-tui */
/**
 * The swarm board as a Tern host shows it: Board, Members and Overview tabs over a read-only state
 * projection. Covers keyboard and Tern navigation, #seq citations, live updates, the evidence markers of
 * the narrator Overview, text hygiene, unmounting and the custom page entry. The terminal's board is
 * covered in swarm-panes.test.tsx.
 */
import { beforeEach, describe, expect, it, vi } from "bun:test";
import { setNativeRenderingForTest } from "@oh-my-pi/pi-tui";
import { describeTree } from "@oh-my-pi/pi-tui/testing/corpus";
import { buildSwarmBoardRows } from "../../../../src/modes/view-model/overlays/swarm-board-projection";
import type { SwarmBoardPost, SwarmBoardState } from "../../../../src/modes/view-model/overlays/swarm-board-types";
import type { NarratorView } from "../../../../src/modes/view-model/overlays/swarm-view-model";
import { clockTime } from "../../../../src/swarm/display";
import { activateAct } from "../../../../src/ui/overlays/panels/swarm-board-model";
import {
	ALICE,
	allNodes,
	type Board,
	boardState,
	clickAct,
	COORDINATOR,
	DOWN,
	ENTER,
	env,
	ESCAPE,
	Harness,
	LEFT,
	member,
	navigateAct,
	overviewRows,
	overviewState,
	PLAN,
	post,
	propOf,
	REEL_PATH,
	RIGHT,
	rowOf,
	SHIFT_TAB,
	TAB,
	TABS,
	UP,
	VIEW,
	withPost,
} from "./swarm-board-harness";

/** Everything the board sends a Tern host, as one string. */
function sent(board: Board): string {
	return JSON.stringify(describeTree(board.root, env));
}

beforeEach(() => setNativeRenderingForTest(true));

describe("keyboard", () => {
	it("moves the selection with j and k and clamps at both ends", () => {
		const board = new Harness().open();
		expect(board.selectedKey).toBe("post-3");

		board.press("k");
		expect(board.selectedKey).toBe("post-2");
		board.press("k");
		expect(board.selectedKey).toBe("post-1");
		board.press("k");
		expect(board.selectedKey).toBe("post-1");
		board.press("j");
		expect(board.selectedKey).toBe("post-2");
		board.press("j");
		board.press("j");
		expect(board.selectedKey).toBe("post-3");
	});

	it("mirrors j and k on the arrow keys and jumps with g, G, Home and End", () => {
		const board = new Harness().open();

		board.press(UP);
		expect(board.selectedKey).toBe("post-2");
		board.press(DOWN);
		expect(board.selectedKey).toBe("post-3");
		board.press("g");
		expect(board.selectedKey).toBe("post-1");
		board.press("G");
		expect(board.selectedKey).toBe("post-3");
		board.press("\x1b[H");
		expect(board.selectedKey).toBe("post-1");
		board.press("\x1b[F");
		expect(board.selectedKey).toBe("post-3");
	});

	it("cycles the tabs with Tab and Shift+Tab", () => {
		const board = new Harness().open();
		expect(board.tab).toBe("board");

		board.press(TAB);
		expect(board.tab).toBe("members");
		expect(board.selectedKey).toBe("member-coordinator");
		board.press(TAB);
		expect(board.tab).toBe("overview");
		board.press(TAB);
		expect(board.tab).toBe("board");
		board.press(SHIFT_TAB);
		expect(board.tab).toBe("overview");
		board.press(SHIFT_TAB);
		expect(board.tab).toBe("members");
		board.press(SHIFT_TAB);
		expect(board.tab).toBe("board");
	});

	it("closes on Esc, refreshes on r and leaves other keys to the host", () => {
		const harness = new Harness();
		const board = harness.open();

		expect(board.press(ESCAPE)).toBe(true);
		expect(harness.closes).toBe(1);
		expect(board.press("r")).toBe(true);
		expect(harness.refreshes).toBe(1);
		expect(harness.closes).toBe(1);
		expect(board.press("x")).toBe(false);
	});

	it("opens the author's conversation on Enter and skips rows that carry zero actions", () => {
		const harness = new Harness(
			boardState({ members: [member("coordinator", { role: "coordinator", lastReadSeq: 1 })] }),
		);
		const board = harness.open();
		expect(board.selectedKey).toBe("unread");

		board.press(ENTER);
		expect(harness.navigations).toEqual([]);

		board.press("j");
		board.press("j");
		expect(board.selectedKey).toBe("post-3");
		board.press(ENTER);
		expect(harness.navigations).toEqual([{ type: "open_conv", target: "bob", label: "Conversation" }]);
	});

	it("opens a member's conversation from the Members tab", () => {
		const harness = new Harness();
		const board = harness.open({ initialTab: "members" });
		board.press("j");
		expect(board.selectedKey).toBe("member-alice");

		board.press(ENTER);
		expect(harness.navigations).toEqual([{ type: "open_conv", target: "alice", label: "Conversation" }]);
	});

	it("cycles through a row's actions with the arrows and wraps around", () => {
		const harness = new Harness(overviewState());
		const board = harness.open({ initialTab: "overview" });
		board.select("attention-att-scope");
		board.press(LEFT);
		board.press(ENTER);
		expect(harness.navigations).toEqual([{ type: "open_conv", target: "alice", label: "alice" }]);
		board.press(RIGHT);
		board.press(ENTER);
		expect(harness.navigations.at(-1)).toEqual({
			type: "open_conv",
			target: "coordinator",
			label: "Open coordinator",
		});
	});

	it("starts on the Unread divider and honors an explicit since", () => {
		const unread = new Harness(
			boardState({ members: [member("coordinator", { role: "coordinator", lastReadSeq: 1 })] }),
		).open();
		expect(unread.selectedKey).toBe("unread");
		expect(sent(unread)).toContain("Unread");

		const since = new Harness().open({ since: 2 });
		expect(since.selectedKey).toBe("unread");
		since.press("j");
		expect(since.selectedKey).toBe("post-3");
	});

	it("showSince reopens the board at the first post after the cursor", () => {
		const board = new Harness().open({ initialTab: "members" });

		board.handle.showSince("board", 1);
		expect(board.tab).toBe("board");
		expect(board.selectedKey).toBe("post-2");
		expect(sent(board)).toContain("Unread");
	});

	it("showTab opens a tab at a post", () => {
		const board = new Harness().open({ initialTab: "overview" });

		board.handle.showTab("board", 1);
		expect(board.tab).toBe("board");
		expect(board.selectedKey).toBe("post-1");
	});
});

describe("overview citations", () => {
	it("jumps from a #seq citation to that post on the Board", () => {
		const harness = new Harness(overviewState());
		const board = harness.open({ initialTab: "overview" });
		board.select("attention-att-scope");
		board.press(RIGHT);

		board.press(ENTER);
		expect(board.tab).toBe("board");
		expect(board.selectedKey).toBe("post-2");
		expect(harness.navigations).toEqual([]);
		expect(sent(board)).toContain("Parser draft is ready.");
	});

	it("jumps from the as-of citation to the newest post it covers", () => {
		const harness = new Harness(overviewState());
		const board = harness.open({ initialTab: "overview" });
		board.select("as-of");

		board.press(ENTER);
		expect(board.tab).toBe("board");
		expect(board.selectedKey).toBe("post-3");
		expect(harness.navigations).toEqual([]);
	});

	it("keeps both the file action and the #seq citation of a reel frame", () => {
		const harness = new Harness(overviewState());
		const board = harness.open({ initialTab: "overview" });
		board.select("reel-0");

		board.press(ENTER);
		expect(harness.navigations).toEqual([{ type: "file", target: REEL_PATH, label: "Open frame" }]);
		expect(board.tab).toBe("overview");

		board.press(RIGHT);
		board.press(ENTER);
		expect(board.tab).toBe("board");
		expect(board.selectedKey).toBe("post-2");
		expect(harness.navigations).toHaveLength(1);
	});

	it("hands a citation of a post the board lacks to the controller", () => {
		const view: NarratorView = {
			...VIEW,
			threads: undefined,
			attention: [{ id: "att-far", kind: "review", severity: "med", title: "Check #9", refs: [{ seq: 9 }] }],
		};
		const harness = new Harness(boardState({ view }));
		const board = harness.open({ initialTab: "overview" });
		board.select("attention-att-far");

		board.press(ENTER);
		expect(board.tab).toBe("overview");
		expect(harness.navigations).toEqual([{ type: "board_post", target: 9, label: "#9" }]);
	});

	it("jumps from a native action button the same way", () => {
		const harness = new Harness(overviewState());
		const board = harness.open({ initialTab: "overview" });
		const act = navigateAct("attention-att-scope", { type: "board_post", target: 2 });
		expect(board.actsOf("attention-att-scope")).toContain(act);

		board.action(act);
		expect(board.tab).toBe("board");
		expect(board.selectedKey).toBe("post-2");
		expect(harness.navigations).toEqual([]);
	});
});

describe("live updates", () => {
	it("shows a new post in the next paint and keeps an older selection", () => {
		const harness = new Harness();
		harness.rows.set(60);
		const board = harness.open();
		board.press("k");
		expect(board.selectedKey).toBe("post-2");

		harness.publish(withPost(harness.state, post(4, "alice", "Fresh evidence from alice.")));
		expect(board.selectedKey).toBe("post-2");
		const text = sent(board);
		expect(text).toContain("Fresh evidence from alice.");
		expect(text).toContain("Unread");
	});

	it("follows the newest post while the selection sits at the end", () => {
		const harness = new Harness();
		const board = harness.open();
		expect(board.selectedKey).toBe("post-3");

		harness.publish(withPost(harness.state, post(4, "bob", "Second look at the overlay.")));
		expect(board.selectedKey).toBe("post-4");
		harness.publish(withPost(harness.state, post(5, "alice", "Merged.")));
		expect(board.selectedKey).toBe("post-5");
		expect(sent(board)).toContain("Merged.");
	});

	it("keeps the Unread divider selected while posts arrive", () => {
		const harness = new Harness(
			boardState({ members: [member("coordinator", { role: "coordinator", lastReadSeq: 1 })] }),
		);
		const board = harness.open();
		expect(board.selectedKey).toBe("unread");

		harness.publish(withPost(harness.state, post(4, "alice", "More news.")));
		expect(board.selectedKey).toBe("unread");
	});

	it("rebuilds the Members and Overview rows from the new state", () => {
		const harness = new Harness(overviewState());
		harness.rows.set(60);
		const members = harness.open({ initialTab: "members" });
		const overview = harness.open({ initialTab: "overview" });

		harness.publish({ ...harness.state, members: [COORDINATOR, ALICE, member("carol", { state: "working" })] });
		expect(sent(members)).toContain("carol · working");
		harness.publish({
			...harness.state,
			view: { ...VIEW, headline: "Rebuilt.", goal: { title: "Ship it", line: "Now." } },
		});
		expect(sent(overview)).toContain("Ship it");
	});
});

describe("overview evidence", () => {
	it.each([true, false])("keeps the headline and running summary visible with goal=%s", includeGoal => {
		const view = { ...VIEW, goal: includeGoal ? VIEW.goal : undefined };
		const board = new Harness(overviewState({ view })).open({ initialTab: "overview" });
		const text = sent(board);
		expect(text.split(VIEW.headline)).toHaveLength(2);
		expect(text).toContain(VIEW.running_summary ?? "");
		if (includeGoal) expect(text).toContain("Board lands after review.");
	});

	it("shows the rejected update next to the last good view", () => {
		const harness = new Harness(
			overviewState({
				viewError: "view.json: invalid narrator view: headline must be non-blank",
				planError: "plan.json is not valid JSON: Unexpected end",
			}),
		);
		const board = harness.open({ initialTab: "overview" });
		const rows = overviewRows(harness.state);

		expect(rows.slice(0, 3).map(item => item.key)).toEqual(["view-error", "plan-error", "goal"]);
		expect(rowOf(rows, "view-error")).toMatchObject({ title: "Overview update rejected", tone: "warning" });
		expect(rowOf(rows, "plan-error")).toMatchObject({ title: "Plan update rejected", tone: "warning" });
		const text = sent(board);
		expect(text).toContain("Overview update rejected");
		expect(text).toContain("headline must be non-blank");
		expect(text).toContain("Plan update rejected");
		expect(text).toContain("Ship the board");
		expect(text).toContain("As of #3");
	});

	it("lists the last good rows in Tern's feed too", () => {
		const board = new Harness(overviewState({ viewError: "view.json is not valid JSON: Unexpected end" })).open({
			initialTab: "overview",
		});
		const keys = board.feedKeys();

		expect(keys.slice(0, 3)).toEqual(["view-error", "goal", "as-of"]);
		expect(keys).toContain("attention-att-scope");
	});

	it("falls back to the plan and the roster when the first view is rejected", () => {
		const posts = [
			post(1, "coordinator", "Kickoff."),
			post(2, "alice", "Parser draft is ready."),
			post(3, "bob", "Overlay reviewed [done]"),
		];
		const state = boardState({ posts, plan: PLAN, viewError: "view.json: invalid narrator view: version must be 1" });
		const rows = overviewRows(state);

		expect(rows.map(item => item.key)).toEqual(["view-error", "goal", "group-t-main", "task-alice", "task-bob"]);
		expect(rowOf(rows, "goal")).toMatchObject({ title: "Ship the board", text: "Audit, build, review." });
		expect(rowOf(rows, "task-alice")).toMatchObject({
			title: "Draft the parser",
			meta: "alice · working",
			actions: [{ type: "board_post", target: 2, label: "#2" }],
		});
		expect(rowOf(rows, "task-bob").meta).toBe("bob · waiting · reported done");
	});

	it("builds the default work group from the roster when neither view nor plan exists", () => {
		const rows = overviewRows(boardState());

		expect(rows.map(item => item.key)).toEqual(["goal", "group-work", "task-alice", "task-bob"]);
		expect(rowOf(rows, "goal").title).toBe("Native swarm");
	});

	it("marks a current view and leaves its verified citations unflagged", () => {
		const rows = overviewRows(overviewState());

		expect(rowOf(rows, "as-of")).toMatchObject({ title: "As of #3 · Current", tone: "muted" });
		expect(rowOf(rows, "attention-att-scope").meta).toBe("Awaiting coordinator · high");
		expect(rowOf(rows, "stream-ws-board").meta).toBe("active · alice · 1/2");
		for (const item of rows) expect(`${item.title} ${item.meta ?? ""}`).not.toContain("Unverified");
	});

	it("marks a view that trails the board as stale", () => {
		const posts = [...boardState().posts, post(4, "alice", "More."), post(5, "bob", "Even more.")];
		const state = overviewState({ posts, head: 5 });
		const rows = overviewRows(state);

		expect(rowOf(rows, "as-of")).toMatchObject({ title: "As of #3 · Stale · board #5", tone: "warning" });
		expect(rowOf(rows, "attention-att-scope").meta).toBe("Awaiting coordinator · high");
		expect(sent(new Harness(state).open({ initialTab: "overview" }))).toContain("Stale · board #5");
	});

	it("marks a view from the future as unverified, with every citation", () => {
		const state = overviewState({ view: { ...VIEW, as_of_seq: 7 } });
		const rows = overviewRows(state);

		expect(rowOf(rows, "as-of")).toMatchObject({
			title: "As of #7 · Unverified",
			tone: "warning",
			actions: [{ type: "board_post", target: 7, label: "#7" }],
		});
		expect(rowOf(rows, "attention-att-scope").meta).toBe("Awaiting coordinator · high · Unverified");
		expect(rowOf(rows, "stream-ws-board").meta).toBe("active · alice · 1/2 · Unverified");
		expect(rowOf(rows, "milestone-m-1").meta).toBe("Milestone · Unverified");
		expect(sent(new Harness(state).open({ initialTab: "overview" }))).toContain("Unverified");
	});

	describe("citations that cannot be verified", () => {
		function citing(refs: NarratorView["attention"][number]["refs"], asOf: number, posts: SwarmBoardPost[]): string {
			const view: NarratorView = {
				...VIEW,
				as_of_seq: asOf,
				threads: undefined,
				attention: [{ id: "att-cite", kind: "stuck", severity: "med", title: "Cited", refs }],
				workstreams: [],
				milestones: [],
				risks: [],
				reel: undefined,
			};
			const head = Math.max(0, ...posts.map(item => item.seq));
			return rowOf(overviewRows(boardState({ view, posts, head })), "attention-att-cite").meta ?? "";
		}
		const all = [post(1, "coordinator", "One."), post(2, "alice", "Two."), post(3, "bob", "Three.")];

		it("accepts known posts and members at the board's head", () => {
			expect(citing([{ seq: 2 }, { member: "alice" }], 3, all)).toBe("stuck · med");
		});

		it("flags a post that the board lacks", () => {
			expect(citing([{ seq: 9 }], 3, all)).toBe("stuck · med · Unverified");
			expect(citing([{ seq: 2 }], 3, [all[0]!, all[2]!])).toBe("stuck · med · Unverified");
		});

		it("flags a post newer than the view's own as-of", () => {
			expect(citing([{ seq: 3 }], 2, all)).toBe("stuck · med · Unverified");
		});

		it("flags a member the roster lacks", () => {
			expect(citing([{ member: "ghost" }], 3, all)).toBe("stuck · med · Unverified");
		});

		it("flags a citation list when any single citation fails", () => {
			expect(citing([{ seq: 1 }, { member: "alice" }, { seq: 8 }], 3, all)).toBe("stuck · med · Unverified");
		});
	});

	it("keeps an fyi item visible when threads leave it out", () => {
		const harness = new Harness(overviewState());
		const rows = overviewRows(harness.state);

		expect(rowOf(rows, "attention-att-fyi")).toMatchObject({ title: "Docs reorganised", meta: "fyi · low" });
		const board = harness.open({ initialTab: "overview" });
		board.select("attention-att-fyi");
		expect(sent(board)).toContain("Docs reorganised");
		expect(board.feedKeys()).toContain("attention-att-fyi");
	});

	it("places attention and workstreams under their thread, in the order the thread lists them", () => {
		expect(overviewRows(overviewState()).map(item => item.key)).toEqual([
			"goal",
			"as-of",
			"phase",
			"thread-t-board",
			"attention-att-scope",
			"stream-ws-board",
			"attention-att-fyi",
			"milestone-m-1",
			"reel-0",
			"feedback",
		]);
	});

	it("labels worker-facing asks as waiting on the coordinator", () => {
		expect(rowOf(overviewRows(overviewState()), "attention-att-scope")).toMatchObject({
			title: "Decide scope",
			text: "Blocks release",
			meta: "Awaiting coordinator · high",
		});
	});
});

describe("members", () => {
	it("shows the narrator's per-member status, the wake rule and the member error", () => {
		const bob = member("bob", {
			unread: 2,
			waitSince: 2,
			error: "quota exhausted",
			lastPostSeq: 3,
			lastPostTime: "t",
		});
		const state = overviewState({ members: [COORDINATOR, ALICE, bob] });
		const rows = buildSwarmBoardRows(state, "members", 0);

		expect(rowOf(rows, "member-alice").text).toContain("Drafting the parser");
		expect(rowOf(rows, "member-alice").meta).toBe("worker · 0 unread");
		expect(rowOf(rows, "member-bob")).toMatchObject({ tone: "error", meta: "worker · 2 unread" });
		expect(rowOf(rows, "member-bob").text).toContain("mentions after #2");
		expect(rowOf(rows, "member-bob").text).toContain("Error: quota exhausted");
		expect(rowOf(rows, "member-coordinator").text).toContain("Waiting on review");

		const harness = new Harness(state);
		harness.rows.set(60);
		const text = sent(harness.open({ initialTab: "members" }));
		expect(text).toContain("bob · waiting");
		expect(text).toContain("Error: quota exhausted");
	});
});

describe("Tern", () => {
	it("draws a card per row between the tabs and the pinned action bar", () => {
		const board = new Harness().open();

		expect(board.root.children().map(child => child.key())).toEqual(["tabs", "feed", "actions"]);
		expect(propOf(board.root.children().at(-1)!, "role")).toBe("omp.actions");
		expect(board.handle.head()).toBe("Native swarm · #3");
		const tabs = board.node("tabs");
		expect(propOf(tabs, "active")).toBe("board");
		expect(propOf(tabs, "items")).toEqual([
			{ id: "board", label: "Board" },
			{ id: "members", label: "Members" },
			{ id: "overview", label: "Overview" },
		]);
		expect(board.selectedKey).toBe("post-3");
		expect(board.feedKeys()).toEqual(["post-1", "post-2", "post-3"]);
		expect(
			board
				.node("feed")
				.children()
				.map(row => row.kind),
		).toEqual(["card", "card", "card"]);
		expect(allNodes(board.root).map(clickAct)).toEqual(expect.arrayContaining(["refresh", "close"]));
	});

	it("sends a post as Markdown and a member's details as text", () => {
		const board = new Harness().open();
		const kinds = (row: string) =>
			board
				.node(row)
				.children()
				.map(child => child.kind);

		expect(kinds("post-1")).toEqual(["md", "row"]);
		board.handle.showTab("members");
		expect(kinds("member-alice")).toEqual(["text", "row"]);
	});

	it("scrolls to a row picked by key and leaves the scroll alone on clicks and unrelated updates", () => {
		const harness = new Harness();
		const board = harness.open();
		const reveals = () =>
			board
				.node("feed")
				.children()
				.flatMap(row => (row.reveal() ? [{ row: row.key(), reveal: row.reveal() }] : []));
		const opened = reveals();
		expect(opened.map(entry => entry.row)).toEqual(["post-3"]);

		board.select("post-1");
		harness.publish(boardState());
		expect(board.selectedKey).toBe("post-1");
		expect(reveals()).toEqual(opened);

		board.press("j");
		expect(board.selectedKey).toBe("post-2");
		expect(reveals().map(entry => entry.row)).toEqual(["post-2"]);
	});

	it("switches tabs from the tab strip and ignores unknown ids", () => {
		const board = new Harness().open();

		board.emit("tabs", { type: "select", key: "tabs", item: "members" });
		expect(board.tab).toBe("members");
		expect(propOf(board.node("tabs"), "active")).toBe("members");
		board.emit("tabs", { type: "select", key: "tabs", item: "elsewhere" });
		expect(board.tab).toBe("members");
	});

	it("selects rows on select and opens them on activate", () => {
		const harness = new Harness();
		const board = harness.open();

		board.select("post-1");
		expect(board.selectedKey).toBe("post-1");
		expect(harness.navigations).toEqual([]);

		board.action(activateAct("post-2"));
		expect(board.selectedKey).toBe("post-2");
		expect(harness.navigations).toEqual([{ type: "open_conv", target: "alice", label: "Conversation" }]);

		board.select("post-404");
		expect(board.selectedKey).toBe("post-2");
	});

	it("routes the close and refresh buttons", () => {
		const harness = new Harness();
		const board = harness.open();

		board.action("close");
		board.action("refresh");
		expect(harness.closes).toBe(1);
		expect(harness.refreshes).toBe(1);
	});

	it("navigates from the action buttons of a board row", () => {
		const harness = new Harness();
		const board = harness.open();
		const acts = board.actsOf("post-2");
		expect(acts).toEqual([navigateAct("post-2", { type: "open_conv", target: "alice" })]);

		board.action(acts[0]!);
		expect(board.selectedKey).toBe("post-2");
		expect(harness.navigations).toEqual([{ type: "open_conv", target: "alice", label: "Conversation" }]);
	});

	describe("action identity", () => {
		const INSERTED: NarratorView = {
			...VIEW,
			attention: [
				{
					id: "att-new",
					kind: "review",
					severity: "med",
					title: "Review the draft",
					refs: [{ member: "bob" }, { member: "alice" }],
					actions: [{ type: "open_conv", target: "bob", label: "Open bob" }],
				},
				...VIEW.attention,
			],
			threads: [{ ...VIEW.threads![0]!, attention: ["att-new", "att-scope"] }],
		};

		it("builds the action string from row key, type and target", () => {
			const board = new Harness(overviewState()).open({ initialTab: "overview" });

			expect(board.actsOf("attention-att-scope")).toEqual([
				navigateAct("attention-att-scope", { type: "open_conv", target: "coordinator" }),
				navigateAct("attention-att-scope", { type: "board_post", target: 2 }),
				navigateAct("attention-att-scope", { type: "open_conv", target: "alice" }),
			]);
			expect(board.actsOf("attention-att-scope")[1]).toBe("navigate:attention-att-scope:board_post%3A2");
		});

		it("routes an action string captured before rows were inserted above it", () => {
			const harness = new Harness(overviewState());
			const board = harness.open({ initialTab: "overview" });
			const before = board.actsOf("attention-att-scope");

			harness.publish(overviewState({ view: INSERTED }));
			expect(board.feedKeys().indexOf("attention-att-new")).toBeLessThan(
				board.feedKeys().indexOf("attention-att-scope"),
			);
			expect(board.actsOf("attention-att-scope")).toEqual(before);
			board.action(before[2]!);
			expect(board.selectedKey).toBe("attention-att-scope");
			expect(harness.navigations).toEqual([{ type: "open_conv", target: "alice", label: "alice" }]);
		});

		it("gives rows that cite the same target different action strings", () => {
			const harness = new Harness(overviewState({ view: INSERTED }));
			const board = harness.open({ initialTab: "overview" });
			const alice = (rowKey: string) => navigateAct(rowKey, { type: "open_conv", target: "alice" });

			expect(board.actsOf("attention-att-new")).toContain(alice("attention-att-new"));
			expect(board.actsOf("attention-att-scope")).toContain(alice("attention-att-scope"));
			const all = allNodes(board.root)
				.flatMap(candidate => clickAct(candidate) ?? [])
				.filter(act => act.startsWith("navigate:"));
			expect(new Set(all).size).toBe(all.length);

			board.action(alice("attention-att-new"));
			expect(board.selectedKey).toBe("attention-att-new");
			board.action(alice("attention-att-scope"));
			expect(board.selectedKey).toBe("attention-att-scope");
			expect(harness.navigations).toHaveLength(2);
		});

		it("ignores the action string of a row that has since disappeared", () => {
			const harness = new Harness(overviewState());
			const board = harness.open({ initialTab: "overview" });
			const [stale] = board.actsOf("attention-att-scope");

			harness.publish(
				overviewState({
					view: {
						...VIEW,
						attention: VIEW.attention.slice(1),
						threads: [{ ...VIEW.threads![0]!, attention: [] }],
					},
				}),
			);
			const selected = board.selectedKey;
			board.action(stale!);
			expect(harness.navigations).toEqual([]);
			expect(board.selectedKey).toBe(selected);
		});

		it("still routes an action string after the tab round trip", () => {
			const harness = new Harness(overviewState());
			const board = harness.open({ initialTab: "overview" });
			const [toCoordinator] = board.actsOf("attention-att-scope");

			board.press(TAB);
			board.press(TAB);
			board.press(TAB);
			expect(board.tab).toBe("overview");
			board.action(toCoordinator!);
			expect(harness.navigations).toEqual([{ type: "open_conv", target: "coordinator", label: "Open coordinator" }]);
		});
	});
});

describe("text hygiene", () => {
	const OSC_LINK = "\x1b]8;;http://evil.example\x07link\x1b]8;;\x07";
	const HOSTILE_TEXT = `hello ${OSC_LINK} \x1b[2Jclear\x00\x08 end`;
	const CONTROL = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/;

	function hostileState(): SwarmBoardState {
		const view: NarratorView = {
			...VIEW,
			goal: { title: "Goal\x1b[2J", line: "Line\x07 here" },
			now: { alice: "Typing\x1b[2J fast" },
			attention: [
				{
					id: "att-scope",
					kind: "decision",
					severity: "high",
					title: "Decide\x1b]0;owned\x07 scope",
					refs: [{ seq: 2 }],
					actions: [{ type: "open_conv", target: "coordinator", label: "Open\x1b[2J coordinator" }],
				},
			],
			threads: undefined,
		};
		return boardState({
			title: "Swarm\x1b[2J\x07 title",
			members: [
				COORDINATOR,
				member("alice", { state: "working", error: "quota\x1b[2J\x07 hit", model: "m\x00odel" }),
			],
			posts: [post(1, "coordinator", HOSTILE_TEXT, "ch\x1b[2Jan"), post(2, "alice", "Plain.")],
			head: 2,
			view,
			viewError: "bad\x1b[2J view\x07",
			planError: "bad\x00 plan",
		});
	}

	it("strips escapes and control characters from every projected row and action label", () => {
		for (const tab of TABS) {
			for (const item of buildSwarmBoardRows(hostileState(), tab, 0)) {
				for (const value of [item.title, item.text, item.meta, ...(item.actions ?? []).map(a => a.label)]) {
					if (value !== undefined) expect(CONTROL.test(value)).toBe(false);
				}
			}
		}
	});

	it("keeps the visible words of a hostile post", () => {
		const post1 = buildSwarmBoardRows(hostileState(), "board", 0).find(item => item.key === "post-1");

		expect(post1?.text).toBe("hello link clear end");
		expect(post1?.meta).toBe(`chan · ${clockTime("2026-10-06T04:11:00Z")}`);
	});

	it("sends Tern only clean strings", () => {
		for (const tab of TABS) {
			const board = new Harness(hostileState()).open({ initialTab: tab });
			expect(JSON.stringify(describeTree(board.root, env))).not.toMatch(/\\u001b|\\u0007|\\u0000|\\u0008|\\u007f/i);
		}
	});
});

describe("unmount", () => {
	it("unsubscribes once and ignores late source events", () => {
		const harness = new Harness();
		const board = harness.open();
		const [listener] = [...harness.listeners];
		const reads = harness.reads;

		board.dispose();
		expect(harness.unsubscribed).toBe(1);
		expect(harness.listeners.size).toBe(0);

		listener!();
		expect(harness.reads).toBe(reads);
		board.dispose();
		expect(harness.unsubscribed).toBe(1);
	});

	it("stops a source update from reaching an unmounted sheet while others keep listening", () => {
		const harness = new Harness();
		const gone = harness.open();
		const kept = harness.open();

		gone.dispose();
		harness.publish(withPost(harness.state, post(4, "alice", "After unmount.")));
		expect(kept.selectedKey).toBe("post-4");
		expect(harness.listeners.size).toBe(1);
	});
});

describe("custom narrator page entry", () => {
	it("opens the page only from Overview with an available revision", () => {
		const requested = vi.fn();
		const harness = new Harness(overviewState({ customPageRevision: "page-v1" }));
		const board = harness.open({ onCustomPage: requested });
		const hasButton = () => allNodes(board.root).some(item => clickAct(item) === "custom-page");

		board.press("o");
		expect(requested).toHaveBeenCalledTimes(0);
		expect(hasButton()).toBe(false);
		board.handle.showTab("overview");
		expect(hasButton()).toBe(true);
		board.press("o");
		board.action("custom-page");
		expect(requested).toHaveBeenCalledTimes(2);
		expect(hasButton()).toBe(true);

		harness.publish(overviewState({ customPageError: "view.html is empty" }));
		expect(sent(board)).toContain("Custom page update rejected");
		board.press("o");
		board.action("custom-page");
		expect(requested).toHaveBeenCalledTimes(2);
		expect(hasButton()).toBe(false);
	});

	it("offers no page without a host to open it", () => {
		const board = new Harness(overviewState({ customPageRevision: "page-v1" })).open({ initialTab: "overview" });

		expect(allNodes(board.root).some(item => clickAct(item) === "custom-page")).toBe(false);
		expect(board.press("o")).toBe(true);
	});
});
