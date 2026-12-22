/**
 * State of the swarm board in the terminal: an Overview, a Roster, the Posts
 * feed and the Message pane over one read-only board projection. One pane
 * holds the keys; the feed follows new posts until the selection leaves its
 * end. The painter (`styles/panels/swarm-board.ts`) lays the panes out,
 * settles their scroll offsets and records how much each shows, which paging
 * needs.
 */
import { type KeyEvent, type Signal, signal } from "@oh-my-pi/pi-tui";
import { flattenLine } from "@oh-my-pi/pi-tui/text/sanitize";
import {
	buildSwarmBoardRows,
	plainText,
	type SwarmBoardRow,
} from "../../../modes/view-model/overlays/swarm-board-projection";
import type {
	SwarmBoardMember,
	SwarmBoardPost,
	SwarmBoardState,
	SwarmBoardTab,
} from "../../../modes/view-model/overlays/swarm-board-types";
import type { NarratorAction } from "../../../modes/view-model/overlays/swarm-view-model";
import type { SwarmBoardSourceOptions } from "./swarm-board-model";

export type SwarmPane = "overview" | "roster" | "posts" | "message";

/** Panes top to bottom, which is also their `Tab` order. */
const PANES: readonly SwarmPane[] = ["overview", "roster", "posts", "message"];

/** How often post ages are read again, ms. */
const AGE_REFRESH_MS = 10_000;

/** One pane's scroll window. */
export interface PaneWindow {
	/** First row shown; the painter clamps it. */
	offset: number;
	/** Rows the pane showed at the last paint. */
	height: number;
	/** Bring the selected row into view at the next paint. */
	reveal: boolean;
}

/** A pane's selection, filter, focus and zoom, kept while a member's conversation is open. */
export interface SwarmPanesView {
	readonly pane: SwarmPane;
	readonly zoomed: boolean;
	readonly messageShown: boolean;
	readonly follow: boolean;
	readonly filter: string | undefined;
	readonly seq: number | undefined;
	readonly member: string | undefined;
}

const TAB_PANE: Readonly<Record<SwarmBoardTab, SwarmPane>> = {
	board: "posts",
	members: "roster",
	overview: "overview",
};
const PANE_TAB: Readonly<Record<SwarmPane, SwarmBoardTab>> = {
	posts: "board",
	message: "board",
	roster: "members",
	overview: "overview",
};

const collator = new Intl.Collator("en", { numeric: true });

/** The coordinator first, then live members by name, then killed ones. */
function orderedMembers(members: readonly SwarmBoardMember[]): SwarmBoardMember[] {
	const rank = (member: SwarmBoardMember): number =>
		member.role === "coordinator" ? 0 : member.state === "killed" ? 2 : 1;
	return members.toSorted((a, b) => rank(a) - rank(b) || collator.compare(a.name, b.name));
}

export class SwarmPanesModel {
	/** Bumped on every change the painter draws. */
	readonly rev: Signal<number> = signal(0);
	/** The time ages are counted from. */
	readonly now: Signal<number> = signal(Date.now());
	readonly windows: Readonly<Record<SwarmPane, PaneWindow>> = {
		overview: { offset: 0, height: 1, reveal: true },
		roster: { offset: 0, height: 1, reveal: true },
		posts: { offset: 0, height: 1, reveal: true },
		message: { offset: 0, height: 1, reveal: false },
	};
	/** Panes on screen at the last paint; `Tab` walks these. */
	shown: readonly SwarmPane[] = ["roster", "posts", "message"];
	readonly #options: SwarmBoardSourceOptions;
	readonly #ageTimer: Timer;
	readonly #expanded = new Set<number>();
	#state!: SwarmBoardState;
	#members: readonly SwarmBoardMember[] = [];
	#posts: readonly SwarmBoardPost[] = [];
	#overview: readonly SwarmBoardRow[] | undefined;
	#mentionable: ReadonlySet<string> = new Set();
	#pane: SwarmPane = "posts";
	#zoomed = false;
	/** The zoom came with a link to the Overview: Esc leaves the board rather than the zoom. */
	#zoomedByLink = false;
	#messageShown = true;
	#follow = true;
	#filter: string | undefined;
	/** The selection the filter was set from, and the one it moved to. */
	#beforeFilter: { readonly seq: number | undefined; readonly moved: number | undefined } | undefined;
	#seq: number | undefined;
	#member: string | undefined;
	#overviewKey: string | undefined;
	#action = 0;
	/** The newest post when following stopped: later ones are new. */
	#seenHead = 0;
	#disposed = false;

	constructor(options: SwarmBoardSourceOptions, view?: SwarmPanesView) {
		this.#options = options;
		if (view) {
			this.#pane = view.pane;
			this.#zoomed = view.zoomed;
			this.#messageShown = view.messageShown;
			this.#follow = view.follow;
			this.#filter = view.filter;
			this.#seq = view.seq;
			this.#member = view.member;
		}
		this.#read();
		this.#seenHead = this.#state.head;
		if (!view) {
			this.#focusTab(options.initialTab ?? "board");
			if (options.since !== undefined) this.#selectSince(options.since);
		}
		this.#ageTimer = setInterval(() => this.now.set(Date.now()), AGE_REFRESH_MS);
		this.#ageTimer.unref?.();
	}

	get state(): SwarmBoardState {
		return this.#state;
	}
	/** The board title on one row, cleaned for display. */
	get title(): string {
		return flattenLine(plainText(this.#state.title));
	}
	get pane(): SwarmPane {
		return this.#pane;
	}
	/** The tab a deep link names for the pane that holds the keys. */
	get tab(): SwarmBoardTab {
		return PANE_TAB[this.#pane];
	}
	get zoomed(): boolean {
		return this.#zoomed;
	}
	get messageShown(): boolean {
		return this.#messageShown;
	}
	get follow(): boolean {
		return this.#follow;
	}
	/** The member the feed is filtered to. */
	get filter(): string | undefined {
		return this.#filter;
	}
	get members(): readonly SwarmBoardMember[] {
		return this.#members;
	}
	/** Posts the feed lists, under the filter. */
	get posts(): readonly SwarmBoardPost[] {
		return this.#posts;
	}
	/** Posts that arrived since following stopped. */
	get newPosts(): number {
		return this.#follow ? 0 : Math.max(0, this.#state.head - this.#seenHead);
	}
	get postIndex(): number {
		return this.#posts.findIndex(post => post.seq === this.#seq);
	}
	get post(): SwarmBoardPost | undefined {
		return this.#posts[this.postIndex];
	}
	get memberIndex(): number {
		return this.#members.findIndex(member => member.name === this.#member);
	}
	get member(): SwarmBoardMember | undefined {
		return this.#members[this.memberIndex];
	}
	/** Whether the lower pane shows the roster's member rather than the selected post. */
	get showsMember(): boolean {
		return this.#pane === "roster";
	}
	/** Every row of the full Overview: the narrator's view, else the coordinator's plan. */
	get overview(): readonly SwarmBoardRow[] {
		return (this.#overview ??= buildSwarmBoardRows(this.#state, "overview", 0));
	}
	get overviewIndex(): number {
		return Math.max(
			0,
			this.overview.findIndex(row => row.key === this.#overviewKey),
		);
	}
	/** Index of the chosen action of the selected Overview row. */
	get action(): number {
		return this.#action;
	}
	/** The board has an Overview to show: a plan, a narrator's view or page, or a rejected update of one. */
	get hasOverview(): boolean {
		const { plan, view, planError, viewError, customPageRevision, customPageError } = this.#state;
		return [plan, view, planError, viewError, customPageRevision, customPageError].some(part => part !== undefined);
	}
	/** An update of the plan, the view or the custom page the board could not take. */
	get overviewRejected(): boolean {
		const { planError, viewError, customPageError } = this.#state;
		return [planError, viewError, customPageError].some(error => error !== undefined);
	}
	/** Names a `@mention` can address, lowercase: members, numbered groups, `all` and `#channels`. */
	get mentionable(): ReadonlySet<string> {
		return this.#mentionable;
	}
	terminalRows(): number {
		return this.#options.rows();
	}
	isExpanded(seq: number): boolean {
		return this.#expanded.has(seq);
	}
	/** A custom page revision and a host that can open it. */
	customPageAvailable(): boolean {
		return Boolean(this.#state.customPageRevision) && this.#options.onCustomPage !== undefined;
	}

	/** The selection, filter, focus and zoom, to reopen the board as it was. */
	view(): SwarmPanesView {
		return {
			pane: this.#pane,
			zoomed: this.#zoomed,
			messageShown: this.#messageShown,
			follow: this.#follow,
			filter: this.#filter,
			seq: this.#seq,
			member: this.#member,
		};
	}

	/** The source changed: read it again. A followed feed moves to the newest post, else the selection stays. */
	reload(): void {
		if (this.#disposed) return;
		this.#read();
		this.now.set(Date.now());
		this.#bump();
	}

	/** Give `tab`'s pane the keys, selecting post `seq` when given. */
	showTab(tab: SwarmBoardTab, seq?: number): void {
		if (this.#disposed) return;
		this.#focusTab(tab);
		if (seq !== undefined) {
			if (!this.#posts.some(post => post.seq === seq)) this.#setFilter(undefined);
			this.#selectPost(this.#posts.findIndex(post => post.seq === seq));
		}
		this.#bump();
	}

	/** Give `tab`'s pane the keys with the first post after `since` selected. */
	showSince(tab: SwarmBoardTab, since: number): void {
		if (this.#disposed) return;
		this.#focusTab(tab);
		this.#selectSince(since);
		this.#bump();
	}

	focus(pane: SwarmPane): void {
		if (pane === this.#pane) return;
		this.#pane = pane;
		this.windows.message.offset = 0;
		this.windows[pane].reveal = pane !== "message";
		this.#bump();
	}

	/** Select the feed's post `seq`. */
	selectSeq(seq: number): void {
		this.#selectPost(this.#posts.findIndex(post => post.seq === seq));
		this.#bump();
	}

	selectMember(name: string): void {
		this.#selectMember(this.#members.findIndex(member => member.name === name));
		this.#bump();
	}

	/** Select the Overview row `key`; true when it was selected already. */
	selectOverview(key: string): boolean {
		if (this.overview[this.overviewIndex]?.key === key) return true;
		this.#overviewKey = key;
		this.#action = 0;
		this.windows.overview.reveal = true;
		this.#bump();
		return false;
	}

	/** Scroll `pane` by `delta` rows, leaving its selection where it is. */
	scrollBy(pane: SwarmPane, delta: number): void {
		const window = this.windows[pane];
		window.offset = Math.max(0, window.offset + delta);
		window.reveal = false;
		this.#bump();
	}

	toggleMessage(): void {
		this.#messageShown = !this.#messageShown;
		if (!this.#messageShown && this.#pane === "message") this.#pane = "posts";
		this.windows.posts.reveal = true;
		this.windows.roster.reveal = true;
		this.#bump();
	}

	/** Unfold the selected post inside the feed, or fold it back. */
	toggleExpanded(seq = this.#seq): void {
		if (seq === undefined) return;
		if (!this.#expanded.delete(seq)) this.#expanded.add(seq);
		this.windows.posts.reveal = true;
		this.#bump();
	}

	/** Open the conversation of the selected member, or of the selected post's author. */
	openMember(): void {
		const name = this.showsMember ? this.#member : this.post?.agent;
		if (name !== undefined) this.#options.onNavigate({ type: "open_conv", target: name, label: name });
	}

	/** Run the chosen action of the selected Overview row: a citation of a post selects it, any other goes to the host. */
	runAction(): void {
		const action = this.overview[this.overviewIndex]?.actions?.[this.#action];
		if (!action) return;
		this.#run(action);
	}

	/** A key offered on the board's layer; true when the board used it. */
	onKey(key: KeyEvent): boolean {
		if (this.#disposed || key.kind === "release") return false;
		switch (key.id) {
			case "escape":
				this.#back();
				return true;
			case "tab":
				this.#cycle(1);
				return true;
			case "shift+tab":
				this.#cycle(-1);
				return true;
			case "enter":
				if (this.#pane !== "overview") this.toggleMessage();
				else if (this.#zoomed) this.runAction();
				else this.#toggleZoom();
				return true;
			case "space":
				this.toggleExpanded();
				return true;
			case "down":
				this.#move(1);
				return true;
			case "up":
				this.#move(-1);
				return true;
			case "home":
				this.#moveTo("start");
				return true;
			case "end":
				this.#moveTo("end");
				return true;
			case "pageUp":
			case "pageDown": {
				const page = Math.max(1, this.windows[this.#pane].height - 1);
				this.#move(key.id === "pageUp" ? -page : page);
				return true;
			}
			case "left":
			case "right":
				return this.#cycleAction(key.id === "left" ? -1 : 1);
		}
		switch (key.text) {
			case " ":
				this.toggleExpanded();
				return true;
			case "j":
				this.#move(1);
				return true;
			case "k":
				this.#move(-1);
				return true;
			case "g":
				this.#moveTo("start");
				return true;
			case "G":
				this.#moveTo("end");
				return true;
			case "[":
			case "]":
				this.#selectPost(this.postIndex + (key.text === "[" ? -1 : 1));
				this.#bump();
				return true;
			case "p":
				this.#toggleFilter();
				return true;
			case "f":
				this.#toggleFollow();
				return true;
			case "z":
				this.#toggleZoom();
				return true;
			case "o":
				if (this.#pane !== "overview") this.openMember();
				else if (this.customPageAvailable()) this.#options.onCustomPage?.();
				return true;
			case "r":
				this.#options.refresh();
				return true;
		}
		return false;
	}

	/** Stop reading the source; later notifications are ignored. */
	dispose(): void {
		this.#disposed = true;
		clearInterval(this.#ageTimer);
	}

	#read(): void {
		const state = this.#options.getState();
		this.#state = state;
		this.#members = orderedMembers(state.members);
		this.#overview = undefined;
		const names = new Set(["all"]);
		for (const member of state.members) {
			names.add(member.name);
			names.add(member.name.replace(/-\d+$/, ""));
			for (const channel of member.channels) names.add(`#${channel}`);
		}
		for (const post of state.posts) if (post.channel) names.add(`#${post.channel}`);
		this.#mentionable = names;
		if (!this.#members.some(member => member.name === this.#member)) this.#member = this.#members[0]?.name;
		if (this.#filter && !this.#members.some(member => member.name === this.#filter)) this.#filter = undefined;
		this.#applyFilter();
	}

	/** List the filter's posts, keeping the selection where it can stay. */
	#applyFilter(): void {
		const name = this.#filter;
		this.#posts =
			name === undefined
				? this.#state.posts
				: this.#state.posts.filter(post => post.agent === name || mentions(post, name));
		if (this.#follow || !this.#posts.some(post => post.seq === this.#seq)) {
			const seq = this.#seq ?? 0;
			const nearest = this.#follow ? undefined : this.#posts.findLast(post => post.seq <= seq);
			const next = (nearest ?? this.#posts.at(-1))?.seq;
			if (next !== this.#seq) this.windows.message.offset = 0;
			this.#seq = next;
			this.windows.posts.reveal = true;
		}
	}

	/** Filter the feed to `name`. Clearing the filter goes back to the post it was set from, unless the selection moved. */
	#setFilter(name: string | undefined): void {
		const from = this.#filter === undefined ? this.#seq : this.#beforeFilter?.seq;
		if (name === undefined && this.#beforeFilter && this.#beforeFilter.moved === this.#seq) this.#seq = from;
		this.#filter = name;
		this.#applyFilter();
		this.#beforeFilter = name === undefined ? undefined : { seq: from, moved: this.#seq };
		this.windows.posts.reveal = true;
	}

	#toggleFilter(): void {
		const name = this.showsMember ? this.#member : this.post?.agent;
		this.#setFilter(name === this.#filter ? undefined : name);
		this.#bump();
	}

	#toggleFollow(): void {
		this.#setFollow(!this.#follow);
		if (this.#follow) this.#selectPost(this.#posts.length - 1);
		this.#bump();
	}

	#setFollow(follow: boolean): void {
		if (follow === this.#follow) return;
		this.#follow = follow;
		this.#seenHead = this.#state.head;
	}

	#toggleZoom(): void {
		this.#zoomed = !this.#zoomed;
		this.#zoomedByLink = false;
		for (const pane of PANES) this.windows[pane].reveal = pane !== "message";
		this.#bump();
	}

	/** Esc backs out one step: the zoom, then the filter, then the board. */
	#back(): void {
		if (this.#zoomed && !this.#zoomedByLink) this.#toggleZoom();
		else if (this.#filter !== undefined) {
			this.#setFilter(undefined);
			this.#bump();
		} else this.#options.onClose();
	}

	#cycle(step: number): void {
		const panes = this.#zoomed ? this.#panes() : this.shown;
		if (panes.length === 0) return;
		const at = panes.indexOf(this.#pane);
		this.focus(panes[(Math.max(0, at) + step + panes.length) % panes.length]!);
	}

	/** Panes the board has, whether or not they fit unzoomed. */
	#panes(): readonly SwarmPane[] {
		return PANES.filter(
			pane => (pane !== "overview" || this.hasOverview) && (pane !== "message" || this.#messageShown),
		);
	}

	#focusTab(tab: SwarmBoardTab): void {
		this.#pane = TAB_PANE[tab];
		// The Overview section is a summary: a link to the Overview opens it whole.
		this.#zoomed = tab === "overview";
		this.#zoomedByLink = this.#zoomed;
		for (const pane of PANES) this.windows[pane].reveal = pane !== "message";
	}

	#selectSince(since: number): void {
		if (this.#filter !== undefined) this.#setFilter(undefined);
		const first = this.#posts.findIndex(post => post.seq > since);
		this.#selectPost(first < 0 ? this.#posts.length - 1 : first);
	}

	#move(delta: number): void {
		if (this.#pane === "message") return this.scrollBy("message", delta);
		if (this.#pane === "roster") this.#selectMember(this.memberIndex + delta);
		else if (this.#pane === "posts") this.#selectPost(this.postIndex + delta);
		else if (this.#zoomed) this.#selectOverviewAt(this.overviewIndex + delta);
		else return this.scrollBy("overview", delta);
		this.#bump();
	}

	#moveTo(edge: "start" | "end"): void {
		this.#move(edge === "start" ? -Number.MAX_SAFE_INTEGER : Number.MAX_SAFE_INTEGER);
	}

	/** Select the feed's post at `index` (clamped). Leaving the end stops following; reaching it resumes. */
	#selectPost(index: number): void {
		const last = this.#posts.length - 1;
		const at = Math.max(0, Math.min(last, index));
		const seq = this.#posts[at]?.seq;
		if (seq === undefined) return;
		if (seq !== this.#seq) this.windows.message.offset = 0;
		this.#seq = seq;
		this.#setFollow(at === last);
		this.windows.posts.reveal = true;
	}

	#selectMember(index: number): void {
		const member = this.#members[Math.max(0, Math.min(this.#members.length - 1, index))];
		if (!member) return;
		if (member.name !== this.#member) this.windows.message.offset = 0;
		this.#member = member.name;
		this.windows.roster.reveal = true;
	}

	#selectOverviewAt(index: number): void {
		const row = this.overview[Math.max(0, Math.min(this.overview.length - 1, index))];
		if (!row) return;
		this.#overviewKey = row.key;
		this.#action = 0;
		this.windows.overview.reveal = true;
	}

	#cycleAction(step: number): boolean {
		if (this.#pane !== "overview" || !this.#zoomed) return false;
		const count = this.overview[this.overviewIndex]?.actions?.length ?? 0;
		if (count) this.#action = (this.#action + step + count) % count;
		this.#bump();
		return true;
	}

	#run(action: NarratorAction): void {
		if (action.type === "board_post" && this.#state.posts.some(post => post.seq === action.target))
			this.showTab("board", action.target);
		else this.#options.onNavigate(action);
	}

	#bump(): void {
		this.rev.update(value => value + 1);
	}
}

/** Whether `post` names `member`: itself, its numbered group, or everyone. */
function mentions(post: SwarmBoardPost, member: string): boolean {
	const group = member.replace(/-\d+$/, "");
	return Boolean(post.all || post.mentions?.some(name => name === member || name === group));
}
