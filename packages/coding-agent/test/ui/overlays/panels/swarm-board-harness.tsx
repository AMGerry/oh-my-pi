/** @jsxImportSource @oh-my-pi/pi-tui */
/** Swarm board fixtures: states to show, a mounted board driven as its host drives it, and the controller's stand-in. */
import { afterEach } from "bun:test";
import {
	type Accessor,
	createRoot,
	resolveChildren,
	setNativeRenderingForTest,
	type Signal,
	signal,
	type UiEvent,
	type UiNode,
} from "@oh-my-pi/pi-tui";
import { bubbleEvent, pathTo } from "@oh-my-pi/pi-tui/dispatch";
import { decodeKey } from "@oh-my-pi/pi-tui/driver/input/keys";
import { paintNode, staticEnvironment } from "@oh-my-pi/pi-tui/term/paint";
import { widgetFor, type WidgetContext } from "@oh-my-pi/pi-tui/term/widgets";
import { loadThemeSync } from "@oh-my-pi/pi-tui/theme/loader";
import { selectAct } from "../../../../src/ui/overlays/panels/swarm-board-model";
import {
	buildSwarmBoardRows,
	type SwarmBoardRow,
} from "../../../../src/modes/view-model/overlays/swarm-board-projection";
import type {
	SwarmBoardMember,
	SwarmBoardPost,
	SwarmBoardState,
	SwarmBoardTab,
} from "../../../../src/modes/view-model/overlays/swarm-board-types";
import type {
	NarratorAction,
	NarratorView,
	SwarmPlan,
} from "../../../../src/modes/view-model/overlays/swarm-view-model";
import {
	SwarmBoard,
	type SwarmBoardHandle,
	type SwarmBoardProps,
} from "../../../../src/ui/overlays/panels/swarm-board";

export const ENTER = "\r";
export const TAB = "\t";
export const SHIFT_TAB = "\x1b[Z";
export const ESCAPE = "\x1b";
export const UP = "\x1b[A";
export const DOWN = "\x1b[B";
export const RIGHT = "\x1b[C";
export const LEFT = "\x1b[D";
export const TABS: readonly SwarmBoardTab[] = ["board", "members", "overview"];

export const THEME = loadThemeSync("dark");
export const env = staticEnvironment(THEME);

export const REEL_PATH = "/brain/conversation-1/shots/board.png";

/** Every part of the narrator contract the Overview shows. */
export const VIEW: NarratorView = {
	version: 1,
	as_of_seq: 3,
	updated_at: "2026-10-06T04:20:00Z",
	headline: "Building the board; review pending.",
	phase: { label: "Review", index: 2, total: 3 },
	goal: { title: "Ship the board", line: "Board lands after review." },
	running_summary: "The reviewer checks the overlay.",
	attention: [
		{
			id: "att-scope",
			kind: "decision",
			severity: "high",
			title: "Decide the scope",
			why: "Blocks the release",
			refs: [{ seq: 2 }, { member: "alice" }],
			actions: [{ type: "open_conv", target: "coordinator", label: "Open coordinator" }],
			short: { title: "Decide scope", line: "Blocks release" },
		},
		{ id: "att-fyi", kind: "fyi", severity: "low", title: "Docs reorganised", refs: [{ member: "bob" }] },
	],
	workstreams: [
		{
			id: "ws-board",
			title: "Board overlay",
			owners: ["alice"],
			state: "active",
			note: "Rows land",
			refs: [{ seq: 3 }],
			progress: { done: 1, total: 2 },
		},
	],
	milestones: [{ id: "m-1", text: "Contract settled", refs: [{ seq: 1 }] }],
	risks: [],
	threads: [
		{
			id: "t-board",
			title: "Board",
			goal: "Show the swarm",
			now: "Reviewing",
			workstreams: ["ws-board"],
			attention: ["att-scope"],
		},
	],
	now: { alice: "Drafting the parser", coordinator: "Waiting on review" },
	reel: { frames: [{ path: REEL_PATH, seq: 2, caption: "Board layout draft" }] },
	feedback_ack: { through_seq: 3, text: "Switched to a board view." },
};

export const PLAN: SwarmPlan = {
	goal: { title: "Ship the board", line: "Audit, build, review." },
	tasks: { alice: "Draft the parser", bob: "Review the overlay" },
	threads: [{ id: "t-main", title: "Board work", goal: "Deliver the board.", tasks: ["alice", "bob"] }],
};

export function post(seq: number, agent: string, text: string, channel?: string): SwarmBoardPost {
	const time = `2026-10-06T04:${String(10 + (seq % 50)).padStart(2, "0")}:00Z`;
	return channel === undefined ? { seq, agent, text, time } : { seq, agent, text, time, channel };
}

export function member(name: string, overrides: Partial<SwarmBoardMember> = {}): SwarmBoardMember {
	return {
		name,
		agentId: `${name}-agent`,
		role: "worker",
		state: "waiting",
		model: "test/model",
		unread: 0,
		lastReadSeq: 0,
		lastPostSeq: 0,
		lastPostTime: null,
		wakeMode: "mentions",
		waitSince: null,
		channels: [],
		...overrides,
	};
}

export const COORDINATOR = member("coordinator", {
	role: "coordinator",
	state: "working",
	wakeMode: null,
	lastReadSeq: 3,
});
export const ALICE = member("alice", { state: "working", lastPostSeq: 2, lastPostTime: "2026-10-06T04:12:00Z" });
export const BOB = member("bob", { unread: 2, waitSince: 2, lastPostSeq: 3, lastPostTime: "2026-10-06T04:13:00Z" });

/** Three posts, all read by the coordinator, so the board opens on its newest post. */
export function boardState(overrides: Partial<SwarmBoardState> = {}): SwarmBoardState {
	return {
		id: "swarm-1",
		title: "Native swarm",
		head: 3,
		members: [COORDINATOR, ALICE, BOB],
		posts: [
			post(1, "coordinator", "Kickoff: build the board."),
			post(2, "alice", "Parser draft is ready."),
			post(3, "bob", "Review pending on the overlay."),
		],
		...overrides,
	};
}

export function overviewState(overrides: Partial<SwarmBoardState> = {}): SwarmBoardState {
	return boardState({ view: VIEW, ...overrides });
}

export function withPost(state: SwarmBoardState, added: SwarmBoardPost): SwarmBoardState {
	return { ...state, head: added.seq, posts: [...state.posts, added] };
}

export function manyPosts(count: number): SwarmBoardPost[] {
	const agents = ["coordinator", "alice", "bob"];
	return Array.from({ length: count }, (_, index) =>
		post(index + 1, agents[index % agents.length]!, `Progress note ${index + 1}: ${"word ".repeat(40)}`),
	);
}

export function plain(line: string): string {
	return Bun.stripANSI(line);
}

export function visible(lines: readonly string[]): string {
	return lines.map(plain).join("\n");
}

export function findNode(root: UiNode, test: (node: UiNode) => boolean): UiNode | undefined {
	if (test(root)) return root;
	for (const child of root.children()) {
		const hit = findNode(child, test);
		if (hit) return hit;
	}
	return undefined;
}

export function allNodes(root: UiNode): UiNode[] {
	return [root, ...root.children().flatMap(allNodes)];
}

export function propOf(node: UiNode, name: string): unknown {
	return Reflect.get(node.props(), name);
}

export function clickAct(node: UiNode): string | undefined {
	const actions = propOf(node, "actions");
	const click: unknown = typeof actions === "object" && actions !== null ? Reflect.get(actions, "click") : undefined;
	return typeof click === "string" ? click : undefined;
}

export function navigateAct(rowKey: string, action: Pick<NarratorAction, "type" | "target">): string {
	return `navigate:${encodeURIComponent(rowKey)}:${encodeURIComponent(`${action.type}:${action.target}`)}`;
}

export function rowOf(rows: readonly SwarmBoardRow[], key: string): SwarmBoardRow {
	const found = rows.find(candidate => candidate.key === key);
	if (found === undefined) throw new Error(`missing row ${key} among ${rows.map(item => item.key).join(", ")}`);
	return found;
}

export function overviewRows(state: SwarmBoardState): SwarmBoardRow[] {
	return buildSwarmBoardRows(state, "overview", 0);
}

/** One mounted sheet, driven the way its host drives it. */
export class Board {
	readonly handle: SwarmBoardHandle;
	readonly #nodes: Accessor<readonly UiNode[]>;
	readonly #dispose: () => void;
	#disposed = false;

	constructor(props: SwarmBoardProps) {
		let handle: SwarmBoardHandle | undefined;
		let disposeRoot: () => void = () => {};
		this.#nodes = createRoot(dispose => {
			disposeRoot = dispose;
			return resolveChildren(SwarmBoard({ ...props, ref: instance => (handle = instance) }));
		});
		this.#dispose = disposeRoot;
		if (!handle) throw new Error("the sheet gave no handle");
		this.handle = handle;
	}

	get root(): UiNode {
		const [root] = this.#nodes();
		if (!root) throw new Error("the sheet built nothing");
		return root;
	}

	get tab(): SwarmBoardTab {
		return this.handle.tab();
	}

	/** The key of the row Tern draws selected. */
	get selectedKey(): string | undefined {
		return this.node("feed")
			.children()
			.find(row => propOf(row, "selected") === true)
			?.key();
	}

	node(key: string): UiNode {
		const found = findNode(this.root, candidate => candidate.key() === key);
		if (!found) throw new Error(`missing node ${key}`);
		return found;
	}

	/** Keys of the feed's rows. */
	feedKeys(): string[] {
		return this.node("feed")
			.children()
			.map(item => item.key() ?? "");
	}

	/** The navigation action strings of one row's buttons, in order. */
	actsOf(rowKey: string): string[] {
		const item = this.node("feed")
			.children()
			.find(row => row.key() === rowKey);
		if (!item) return [];
		return allNodes(item).flatMap(candidate => {
			const act = clickAct(candidate);
			return act?.startsWith("navigate:") ? [act] : [];
		});
	}

	press(raw: string): boolean {
		const key = decodeKey(raw, { kitty: false, backspaceIsCtrl: false });
		if (!key) throw new Error(`undecodable key ${JSON.stringify(raw)}`);
		return this.handle.onKey(key);
	}

	/** A UI event from Tern, delivered to the node keyed `key` (the root for ""). */
	emit(key: string, event: UiEvent): void {
		const target = key === "" ? this.root : this.node(key);
		bubbleEvent(pathTo([this.root], target), event);
	}

	select(item: string): void {
		this.action(selectAct(item));
	}

	action(act: string): void {
		this.emit("", { type: "action", key: "", act, mods: [] });
	}

	paint(width: number, height?: number): string[] {
		return [...paintNode(env, this.root, width, height).rows];
	}

	/** A terminal pointer event at a cell of the sheet painted at `width`. */
	pointer(row: number, col: number, button: "left" | "wheel-down" | "wheel-up", width = 80): boolean {
		const hits = paintNode(env, this.root, width).hits ?? [];
		for (let index = hits.length - 1; index >= 0; index--) {
			const hit = hits[index]!;
			if (row < hit.row || col < hit.col || row >= hit.row + hit.height || col >= hit.col + hit.width) continue;
			const widget = widgetFor(hit.node);
			const cx: WidgetContext = {
				emit: event => void bubbleEvent(pathTo([this.root], hit.node), event),
				state: <T,>(_name: string, init: () => T): Signal<T> => signal(init()),
				keypath: "",
				focus: () => {},
				pageRows: 20,
			};
			const mouse = { row, col, button, action: "press", mods: [] } as const;
			if (widget?.mouse?.(hit.node, mouse, { row: row - hit.row, col: col - hit.col }, cx, hit)) return true;
		}
		return false;
	}

	/** Row of the painted line containing `text`. */
	lineOf(text: string, width = 80): number {
		return this.paint(width).findIndex(line => plain(line).includes(text));
	}

	dispose(): void {
		if (this.#disposed) return;
		this.#disposed = true;
		this.#dispose();
	}
}

/** Stand-in for the controller: owns the state, the listeners and every callback the sheet calls. */
export class Harness {
	state: SwarmBoardState;
	readonly rows: Signal<number> = signal(24);
	readonly listeners = new Set<() => void>();
	readonly navigations: NarratorAction[] = [];
	unsubscribed = 0;
	closes = 0;
	refreshes = 0;
	reads = 0;

	constructor(state: SwarmBoardState = boardState()) {
		this.state = state;
	}

	props(overrides: Partial<SwarmBoardProps> = {}): SwarmBoardProps {
		return {
			rows: this.rows,
			getState: () => {
				this.reads++;
				return this.state;
			},
			subscribe: listener => {
				this.listeners.add(listener);
				return () => {
					this.listeners.delete(listener);
					this.unsubscribed++;
				};
			},
			onClose: () => {
				this.closes++;
			},
			onNavigate: action => {
				this.navigations.push(action);
			},
			refresh: () => {
				this.refreshes++;
			},
			...overrides,
		};
	}

	open(overrides: Partial<SwarmBoardProps> = {}): Board {
		const board = new Board(this.props(overrides));
		opened.push(board);
		return board;
	}

	/** The source changed: store the new state and notify every subscriber. */
	publish(next: SwarmBoardState): void {
		this.state = next;
		for (const listener of this.listeners) listener();
	}
}
const opened: Board[] = [];

afterEach(() => {
	for (const board of opened.splice(0)) board.dispose();
	setNativeRenderingForTest(false);
});
