/**
 * The swarm board in the terminal, full screen:
 *
 * ```
 * (bee)  Swarm board "Parser rewrite" · 23 posts · [follow: on]
 * ──────────────────────────────────────────────────────────────
 * Overview · 2 of 5 tasks done                 (tall windows, once there is a plan)
 * ──────────────────────────────────────────────────────────────
 * Roster · 18 members, 6 waiting · all on Opus (High) · 1-14 of 18
 *   🐝 parser  ● working  posted 1m ago
 * ──────────────────────────────────────────────────────────────
 * Posts · 23 total · rows 4-23 of 23
 * > #23  01:56 parser @verify Ready for review
 * ──────────────────────────────────────────────────────────────
 * Message · #23 parser · 01:56:50
 *   the selected post as Markdown, or the selected member's details
 * ──────────────────────────────────────────────────────────────
 * Post 23/23 (seq #23 by parser at 01:56:50, just now)
 *   tab switch pane · enter hide message · … · esc back
 * ```
 *
 * The bee shows from {@link BEE_MIN_ROWS} rows and {@link BEE_MIN_COLUMNS}
 * columns. A zoomed board, and one too short for its panes, shows the focused
 * pane alone; under 8 columns or 6 rows it is a bare summary. Zoomed, the
 * Overview lists every narrator item with its actions, the chosen one of the
 * selected row bracketed.
 */
import { type Block, defineRolePainter, EMPTY_BLOCK, type Hit, type PaintContext } from "@oh-my-pi/pi-tui/term/paint";
import { defineRoleWidget } from "@oh-my-pi/pi-tui/term/widgets";
import { flattenLine } from "@oh-my-pi/pi-tui/text/sanitize";
import { renderMarkdown } from "@oh-my-pi/pi-tui/text/markdown/index";
import { padTo, truncate, visibleWidth, wrap } from "@oh-my-pi/pi-tui/text/width";
import { type Theme, themeCacheId } from "@oh-my-pi/pi-tui/theme/contract";
import { formatCount } from "@oh-my-pi/pi-utils";
import { plainText, type SwarmBoardRow } from "../../../modes/view-model/overlays/swarm-board-projection";
import { swarmOverview } from "../../../modes/view-model/overlays/swarm-overview";
import type { SwarmBoardMember, SwarmBoardPost } from "../../../modes/view-model/overlays/swarm-board-types";
import { clockTime, modelLabel, postAge, stateLabel } from "../../../swarm/display";
import type { PaneWindow, SwarmPane, SwarmPanesModel } from "../../overlays/panels/swarm-panes";
import { rule, termOf } from "./common";
import { BEE_ROWS, beeRows } from "./swarm-bee";

/** Role of the sheet's root column in the terminal. */
export const SWARM_BOARD_ROLE = "omp.swarm.board";
/** Window size from which the header shows the bee. */
export const BEE_MIN_ROWS = 35;
export const BEE_MIN_COLUMNS = 60;
/** Rows from which the Overview section shows beside the other panes. */
const OVERVIEW_MIN_ROWS = 28;
/** Rows from which the panes stack; a shorter board shows the focused one. */
const STACK_MIN_ROWS = 16;
/** Rows under which the rules and the status row give way to the pane. */
const RULES_MIN_ROWS = 12;
/** Rows from which the Message pane shows beside the feed. */
const MESSAGE_MIN_ROWS = 20;
/** Lines the wheel scrolls. */
const WHEEL_LINES = 3;
/** Longest name a column makes room for. */
const NAME_CELLS = 24;
/** Characters of a post a feed row reads: more than any terminal is wide. */
const ROW_CHARS = 2_000;
/** Theme color of a `@mention`. */
const MENTION = "thinkingXhigh";

/** A painted row and what a click on it means. */
interface Line {
	readonly text: string;
	readonly item?: string;
}

/** A pane drawn into the rows it got. */
interface Section {
	readonly heading: string;
	readonly lines: readonly Line[];
}

interface Paint {
	readonly theme: Theme;
	readonly model: SwarmPanesModel;
	readonly width: number;
	readonly now: number;
	readonly hyperlinks: boolean;
}

/** Board text on one row, without escapes or control characters. */
const flat = (text: string): string => flattenLine(plainText(text));
const modelName = (member: SwarmBoardMember): string => modelLabel(flat(member.model));
const dot = (theme: Theme): string => theme.fg("dim", " · ");
const ascii = (theme: Theme): boolean => theme.symbols.preset === "ascii";

function cursor(theme: Theme, selected: boolean): string {
	return selected ? `${theme.style("strong", theme.fg("accent", ">"))} ` : "  ";
}

/** `Roster · 18 members · …`: the name bold, in the accent color while the pane holds the keys. */
function heading(paint: Paint, pane: SwarmPane, name: string, facts: readonly (string | undefined)[]): string {
	const { theme, model } = paint;
	const title = theme.style("strong", theme.fg(model.pane === pane ? "accent" : "text", name));
	const shown = facts.filter((fact): fact is string => fact !== undefined && fact !== "");
	return [title, ...shown.map(fact => theme.fg("muted", flat(fact)))].join(dot(theme));
}

/** Settle a pane's offset over `total` rows, showing rows `start … end - 1` when it asked to. */
function settle(window: PaneWindow, height: number, total: number, start: number, end: number): number {
	if (window.reveal || window.height !== height) {
		if (start < window.offset || end - start > height) window.offset = start;
		else if (end > window.offset + height) window.offset = end - height;
	}
	window.reveal = false;
	window.height = height;
	window.offset = Math.max(0, Math.min(window.offset, total - height));
	return window.offset;
}

/** `1-14 of 18` while a pane shows part of its rows. */
function range(offset: number, height: number, total: number): string | undefined {
	return total > height && height > 0 ? `${offset + 1}-${Math.min(total, offset + height)} of ${total}` : undefined;
}

function nameWidth(names: Iterable<string>): number {
	let width = 0;
	for (const name of names) width = Math.max(width, visibleWidth(name));
	return Math.min(width, NAME_CELLS);
}

function styledState(theme: Theme, member: SwarmBoardMember): string {
	const label = stateLabel(member);
	const plain = ascii(theme);
	switch (label) {
		case "working":
			return theme.style("strong", theme.fg("success", `${plain ? "*" : "●"} working`));
		case "failed":
			return theme.style("strong", theme.fg("error", `${plain ? "x" : "✗"} failed`));
		case "killed":
			return theme.fg("dim", `${plain ? "x" : "✗"} killed`);
		case "stopped":
			return theme.fg("muted", `${plain ? "-" : "■"} stopped`);
		default:
			return theme.fg("muted", `${plain ? "o" : "○"} waiting`);
	}
}

/** What a member is on: its failure, the narrator's line about it, or its task in the plan. */
function memberNote(paint: Paint, member: SwarmBoardMember): string {
	const { theme, model } = paint;
	if (member.error) return theme.fg("error", flat(member.error));
	const note = model.state.view?.now?.[member.name] ?? model.state.plan?.tasks[member.name];
	return note ? theme.fg("dim", flat(note)) : "";
}

/** The model every live member runs on, when they share one. */
function sharedModel(members: readonly SwarmBoardMember[]): string | undefined {
	const models = new Set(members.filter(member => member.state !== "killed").map(member => member.model));
	return models.size === 1 ? models.values().next().value : undefined;
}

function rosterSection(paint: Paint, height: number): Section {
	const { theme, model, width } = paint;
	const members = model.members;
	const selected = model.memberIndex;
	const offset = settle(model.windows.roster, height, members.length, selected, selected + 1);
	const shared = sharedModel(members);
	const waiting = members.filter(member => stateLabel(member) === "waiting").length;
	const failed = members.filter(member => stateLabel(member) === "failed").length;
	const counts = [
		formatCount("member", members.length),
		...(waiting ? [`${waiting} waiting`] : []),
		...(failed ? [`${failed} failed`] : []),
	].join(", ");
	const names = nameWidth(members.map(member => flat(member.name)));
	const models = shared === undefined ? nameWidth(members.map(member => modelName(member))) : 0;
	const focused = model.pane === "roster";
	const lines = members.slice(offset, offset + height).map((member, index): Line => {
		const chosen = focused && offset + index === selected;
		const live = member.state !== "killed";
		const name = padTo(truncate(flat(member.name), names), names);
		const cells = [
			`${cursor(theme, chosen)}${ascii(theme) ? "" : live ? "🐝 " : "   "}${
				chosen ? theme.style("strong", theme.fg("accent", name)) : theme.fg(live ? "text" : "dim", name)
			}`,
			padTo(styledState(theme, member), 9),
			...(models ? [padTo(theme.fg("muted", truncate(modelName(member), models)), models)] : []),
			padTo(member.lastPostTime ? theme.fg("dim", `posted ${postAge(member.lastPostTime, paint.now)}`) : "", 15),
			memberNote(paint, member),
		];
		return { text: truncate(cells.join("  ").trimEnd(), width), item: `member:${member.name}` };
	});
	if (members.length === 0 && height > 0) lines.push({ text: theme.fg("dim", "  No members yet") });
	return {
		heading: heading(paint, "roster", "Roster", [
			counts,
			shared === undefined ? undefined : `all on ${modelLabel(flat(shared))}`,
			range(offset, height, members.length),
		]),
		lines,
	};
}

/** `text` with every `@name` the board knows in the mention color, the rest in `color`. */
function withMentions(paint: Paint, text: string, color: string): string {
	const { theme, model } = paint;
	let out = "";
	let at = 0;
	for (const match of text.matchAll(/(?<![\w@-])@(#?[A-Za-z][\w-]*)/g)) {
		if (!model.mentionable.has(match[1]!.toLowerCase())) continue;
		if (match.index > at) out += theme.fg(color, text.slice(at, match.index));
		out += theme.fg(MENTION, match[0]);
		at = match.index + match[0].length;
	}
	return at < text.length ? out + theme.fg(color, text.slice(at)) : out;
}

function postsSection(paint: Paint, height: number): Section {
	const { theme, model, width } = paint;
	const posts = model.posts;
	const total = model.state.posts.length;
	const wide = width >= BEE_MIN_COLUMNS;
	const seqWidth = String(posts.at(-1)?.seq ?? 0).length + 1;
	const authors = nameWidth(new Set(posts.map(post => flat(post.agent))));
	const lead = 2 + seqWidth + 2 + (wide ? 6 : 0) + authors + 1;
	const unfolded = (post: SwarmBoardPost): string[] =>
		wrap(plainText(post.text), Math.max(1, width - lead)).map(line => line.trimEnd());
	const starts: number[] = [];
	const texts = new Map<number, string[]>();
	let rows = 0;
	for (const post of posts) {
		starts.push(rows);
		if (!model.isExpanded(post.seq)) {
			rows++;
			continue;
		}
		const lines = unfolded(post);
		texts.set(post.seq, lines);
		rows += Math.max(1, lines.length);
	}
	const selected = model.postIndex;
	const start = starts[selected] ?? 0;
	const offset = settle(model.windows.posts, height, rows, start, starts[selected + 1] ?? rows);
	const lines: Line[] = [];
	let index = Math.max(
		0,
		starts.findLastIndex(row => row <= offset),
	);
	for (; index < posts.length && lines.length < height; index++) {
		const post = posts[index]!;
		const chosen = index === selected;
		const color = post.kind === "brief" ? "muted" : "text";
		const facts = `${padTo(`#${post.seq}`, seqWidth)}  ${wide ? `${clockTime(post.time).padEnd(5)} ` : ""}${padTo(truncate(flat(post.agent), authors), authors)}`;
		const styled = chosen ? theme.style("strong", theme.fg("accent", facts)) : theme.fg("text", facts);
		const body = texts.get(post.seq) ?? [flat(post.text.slice(0, ROW_CHARS))];
		const plainBrief = post.kind === "brief" && !chosen;
		for (const [row, line] of body.entries()) {
			if (starts[index]! + row < offset || lines.length >= height) continue;
			const text = plainBrief ? theme.fg(color, line) : withMentions(paint, line, color);
			lines.push({
				text: truncate(`${row === 0 ? `${cursor(theme, chosen)}${styled} ` : " ".repeat(lead)}${text}`, width),
				item: `post:${post.seq}`,
			});
		}
	}
	if (posts.length === 0 && height > 0) {
		const empty = model.filter ? `No posts by or to ${model.filter} yet · esc to show all` : "No posts yet";
		lines.push({ text: theme.fg("dim", `  ${empty}`) });
	}
	const shown = range(offset, height, rows);
	return {
		heading: `${heading(paint, "posts", "Posts", [
			model.filter ? `${posts.length} of ${total} by or to ${model.filter}` : `${total} total`,
			shown && `rows ${shown}`,
		])}${model.newPosts ? `${dot(theme)}${theme.fg("accent", `${model.newPosts} new`)}` : ""}`,
		lines,
	};
}

interface MessageCache {
	readonly key: string;
	readonly rows: readonly string[];
}
const messages = new WeakMap<SwarmPanesModel, MessageCache>();

/** A post's Markdown rows at `width`, rendered once per post, width and theme. */
function messageRows(paint: Paint, post: SwarmBoardPost, width: number): readonly string[] {
	const key = `${paint.model.state.id}:${post.seq}:${width}:${themeCacheId(paint.theme)}:${paint.hyperlinks}`;
	const cached = messages.get(paint.model);
	if (cached?.key === key) return cached.rows;
	const rows = renderMarkdown(plainText(post.text), width, { theme: paint.theme, hyperlinks: paint.hyperlinks });
	messages.set(paint.model, { key, rows });
	return rows;
}

function memberRows(paint: Paint, member: SwarmBoardMember, width: number): string[] {
	const { theme, model } = paint;
	const facts: [string, string][] = [["Model", modelName(member)]];
	const task = model.state.plan?.tasks[member.name];
	const now = model.state.view?.now?.[member.name];
	if (task) facts.push(["Task", task]);
	if (now) facts.push(["Now", now]);
	if (member.wakeMode)
		facts.push([
			"Waiting for",
			`${member.wakeMode === "mentions" ? "a post that names it" : "any post"} after #${member.waitSince ?? member.lastReadSeq}`,
		]);
	facts.push(["Read", `through #${member.lastReadSeq}${member.unread ? ` · ${member.unread} unread` : ""}`]);
	if (member.lastPostTime)
		facts.push([
			"Last post",
			`#${member.lastPostSeq} at ${clockTime(member.lastPostTime, true)}, ${postAge(member.lastPostTime, paint.now)}`,
		]);
	if (member.channels.length) facts.push(["Channels", member.channels.map(channel => `#${channel}`).join(", ")]);
	if (member.error) facts.unshift(["Error", member.error]);
	const label = Math.max(...facts.map(([name]) => name.length)) + 2;
	return facts.flatMap(([name, value]) =>
		wrap(theme.fg(name === "Error" ? "error" : "text", flat(value)), Math.max(1, width - label)).map(
			(line, row) => `${theme.fg("dim", (row === 0 ? name : "").padEnd(label))}${line}`,
		),
	);
}

function messageSection(paint: Paint, height: number): Section {
	const { theme, model, width } = paint;
	const inner = Math.max(1, width - 4);
	const member = model.showsMember ? model.member : undefined;
	const post = model.showsMember ? undefined : model.post;
	const rows = member ? memberRows(paint, member, inner) : post ? messageRows(paint, post, inner) : [];
	const offset = settle(model.windows.message, height, rows.length, 0, 0);
	const lines = rows.slice(offset, offset + height).map((row): Line => ({ text: `  ${row}`, item: "pane:message" }));
	if (rows.length === 0 && height > 0)
		lines.push({ text: theme.fg("dim", model.showsMember ? "  No member selected" : "  No post selected") });
	const shown = range(offset, height, rows.length);
	return {
		heading: member
			? heading(paint, "message", "Member", [member.name, member.role, shown && `lines ${shown}`])
			: heading(paint, "message", "Message", [
					post && `#${post.seq} ${post.agent}`,
					post && clockTime(post.time, true),
					post?.channel && `#${post.channel}`,
					shown && `lines ${shown}`,
				]),
		lines,
	};
}

const OVERVIEW_GLYPHS = {
	attention: ["!", "!", "warning"],
	working: ["●", "*", "success"],
	review: ["◐", "o", "accent"],
	waiting: ["○", "o", "muted"],
	blocked: ["■", "x", "warning"],
	failed: ["✗", "x", "error"],
	done: ["✓", "+", "success"],
} as const;

/** The Overview beside the other panes: the goal, what needs attention, and one row per group of work. */
function overviewSection(paint: Paint, height: number): Section {
	const { theme, model, width } = paint;
	const overview = swarmOverview(model.state);
	const goal = `  ${theme.style("strong", theme.fg("text", flat(overview.goal)))}${overview.line ? `  ${theme.fg("dim", flat(overview.line))}` : ""}`;
	const names = nameWidth(overview.items.map(item => flat(item.title)));
	const all: Line[] = [
		{ text: goal, item: "pane:overview" },
		...overview.items.map((item): Line => {
			const [glyph, plain, color] = OVERVIEW_GLYPHS[item.state];
			const title = padTo(truncate(flat(item.title), names), names);
			return {
				text: `  ${theme.fg(color, ascii(theme) ? plain : glyph)} ${theme.fg("text", title)}  ${theme.fg("muted", flat(item.note))}`,
				item: "pane:overview",
			};
		}),
	];
	const offset = settle(model.windows.overview, height, all.length, 0, 0);
	const rejected = model.overviewRejected ? `${dot(theme)}${theme.fg("warning", "last update rejected")}` : "";
	return {
		heading: `${heading(paint, "overview", "Overview", [
			overview.total ? `${overview.done} of ${overview.total} tasks done` : undefined,
			overview.blocked ? `${overview.blocked} blocked` : undefined,
			overview.stale ? `as of #${overview.asOf}` : undefined,
			range(offset, height, all.length),
		])}${rejected}`,
		lines: all.slice(offset, offset + height).map(line => ({ ...line, text: truncate(line.text, width) })),
	};
}

/** Every row of the narrator's view or the plan, selectable, with its actions. */
function fullOverviewSection(paint: Paint, height: number): Section {
	const { theme, model, width } = paint;
	const room = Math.max(1, width - 4);
	const all: Line[] = [];
	let start = 0;
	let end = 0;
	const color = (row: SwarmBoardRow, chosen: boolean): string =>
		chosen ? "accent" : row.tone === "muted" ? "dim" : (row.tone ?? "text");
	for (const [index, row] of model.overview.entries()) {
		const chosen = index === model.overviewIndex;
		const item = `overview:${row.key}`;
		if (chosen) start = all.length;
		for (const [line, value] of wrap(theme.fg(color(row, chosen), row.title), room).entries())
			all.push({ text: `${line === 0 ? cursor(theme, chosen) : "  "}${value}`, item });
		for (const value of row.text ? wrap(row.text, room) : []) all.push({ text: `  ${value}`, item });
		for (const value of row.meta ? wrap(theme.fg("dim", row.meta), room) : []) all.push({ text: `  ${value}`, item });
		if (row.actions?.length) {
			const actions = row.actions.map((action, at) =>
				chosen && at === model.action
					? theme.fg("accent", `[${action.label}]`)
					: theme.fg(chosen ? "text" : "dim", action.label),
			);
			for (const value of wrap(actions.join("  "), room)) all.push({ text: `  ${value}`, item });
		}
		if (chosen) end = all.length;
		all.push({ text: "", item });
	}
	const offset = settle(model.windows.overview, height, all.length, start, end);
	const shown = range(offset, height, all.length);
	return {
		heading: heading(paint, "overview", "Overview", [shown && `lines ${shown}`]),
		lines: all.slice(offset, offset + height),
	};
}

function section(paint: Paint, pane: SwarmPane, height: number, alone: boolean): Section {
	switch (pane) {
		case "overview":
			return alone ? fullOverviewSection(paint, height) : overviewSection(paint, height);
		case "roster":
			return rosterSection(paint, height);
		case "posts":
			return postsSection(paint, height);
		case "message":
			return messageSection(paint, height);
	}
}

function titleLine(paint: Paint): string {
	const { theme, model } = paint;
	const name = theme.style("strong", theme.fg("accent", "Swarm board"));
	if (!model.state.id && model.members.length === 0) return `${name}${dot(theme)}${theme.fg("text", "no swarm yet")}`;
	return [
		`${name} ${theme.fg("text", `"${model.title}"`)}`,
		theme.fg("text", formatCount("post", model.state.posts.length)),
		model.follow
			? theme.fg("success", "[follow: on]")
			: `${theme.fg("dim", "[follow: off]")}${dot(theme)}${theme.fg("text", `latest #${model.state.head}`)}`,
		...(model.zoomed ? [theme.fg("dim", "[zoom]")] : []),
	].join(dot(theme));
}

/** Where the selection is, in words; the board's read error while it has one. */
function statusLine(paint: Paint): string {
	const { theme, model } = paint;
	const error = model.state.error;
	if (error) return theme.fg("error", flat(`Could not read the board, showing the last copy: ${error}`));
	const post = model.post;
	const member = model.member;
	let text = "";
	if (model.pane === "roster" && member)
		text = `Member ${model.memberIndex + 1}/${model.members.length}: ${member.name} (${stateLabel(member)})`;
	else if (model.pane === "overview") text = `Overview of "${model.title}"`;
	else if (post)
		text = `Post ${model.postIndex + 1}/${model.posts.length} (seq #${post.seq} by ${post.agent} at ${clockTime(post.time, true)}, ${postAge(post.time, paint.now)})`;
	return theme.fg("muted", flat(text));
}

/** The keys the focused pane takes, as many as fit; `esc` always shows. */
function hintLine(paint: Paint): string {
	const { theme, model, width } = paint;
	const message: [string, string] = [
		"enter",
		`${model.messageShown ? "hide" : "show"} ${model.showsMember ? "details" : "message"}`,
	];
	const zoom: [string, string] = ["z", model.zoomed ? "unzoom" : "zoom"];
	const actions = model.overview[model.overviewIndex]?.actions?.length ?? 0;
	const middle: [string, string][] =
		model.pane === "overview"
			? [
					...(!model.zoomed ? ([["enter", "details"]] as [string, string][]) : []),
					...(model.zoomed && actions ? ([["enter", "open"]] as [string, string][]) : []),
					...(model.zoomed && actions > 1 ? ([["←/→", "choose"]] as [string, string][]) : []),
					...(model.customPageAvailable() ? ([["o", "custom page"]] as [string, string][]) : []),
					zoom,
				]
			: model.pane === "message"
				? [["[ ]", "step posts"], message, ["o", "open"], zoom]
				: [
						message,
						...(model.pane === "posts"
							? ([["space", model.post && model.isExpanded(model.post.seq) ? "collapse" : "expand"]] as [
									string,
									string,
								][])
							: []),
						["p", model.filter ? "show all" : "filter"],
						["o", "open"],
						["f", "follow"],
						zoom,
					];
	const draw = ([key, label]: readonly [string, string]): string =>
		`${theme.style("strong", theme.fg("accent", key))} ${theme.fg("dim", label)}`;
	const last = draw(["esc", "back"]);
	let line = "  ";
	for (const hint of [["tab", "switch pane"] as [string, string], ...middle]) {
		const next = `${line}${draw(hint)}${dot(theme)}`;
		if (visibleWidth(next) + visibleWidth(last) > width) break;
		line = next;
	}
	return truncate(`${line}${last}`, width);
}

/** The rows each stacked pane gets of `room`, or undefined when the focused pane has to stand alone. */
function stack(model: SwarmPanesModel, height: number, header: number): [SwarmPane, number][] | undefined {
	if (model.zoomed || height < STACK_MIN_ROWS) return undefined;
	const panes: SwarmPane[] = [
		...(model.hasOverview && height >= OVERVIEW_MIN_ROWS ? (["overview"] as const) : []),
		"roster",
		"posts",
		...(model.messageShown && height >= MESSAGE_MIN_ROWS ? (["message"] as const) : []),
	];
	if (!panes.includes(model.pane)) return undefined;
	// Each pane takes a heading and the rule above it; the footer takes a rule and two rows.
	const room = height - header - panes.length * 2 - 3;
	const rows: Record<SwarmPane, number> = {
		overview: panes.includes("overview")
			? Math.min(swarmOverview(model.state).items.length + 1, Math.max(3, Math.round(room / 5)))
			: 0,
		roster: Math.min(Math.max(1, model.members.length), Math.max(3, Math.round(room / 3))),
		message: panes.includes("message") ? Math.max(3, Math.min(14, Math.round(room / 6))) : 0,
		posts: 0,
	};
	rows.posts = room - rows.overview - rows.roster - rows.message;
	return panes.map(pane => [pane, rows[pane]]);
}

/** The tiny-viewport summary: the board and the selected post, wrapped to `width`. */
function compact(model: SwarmPanesModel, width: number, height: number): Block {
	const post = model.post;
	const lines = [
		`Swarm · #${model.state.head}`,
		...(post ? [flat(`${post.agent}: ${post.text}`)] : ["No posts yet"]),
		"esc back",
	].flatMap(value => (width > 0 ? wrap(value, width) : []));
	return { rows: lines.slice(0, height).map(line => truncate(line, width, "")) };
}

function paintBoard(paint: Paint, height: number): Line[] {
	const { theme, model, width } = paint;
	const lines: Line[] = [];
	const bee = height >= BEE_MIN_ROWS && width >= BEE_MIN_COLUMNS && theme.depth !== "16" && !ascii(theme);
	const title = titleLine(paint);
	if (bee) {
		const titleRow = Math.floor((BEE_ROWS - 1) / 2);
		for (const [row, pixels] of beeRows(theme.depth).entries())
			lines.push({ text: truncate(` ${pixels}${row === titleRow ? `  ${title}` : ""}`, width) });
	} else lines.push({ text: truncate(title, width) });

	const line = { text: rule(theme, "border", width) };
	if (!model.state.id && model.members.length === 0 && !model.state.error) {
		const help = [
			theme.fg("text", "This session has no swarm yet."),
			`${theme.fg("dim", "Type")} ${theme.fg("accent", "/swarm")} ${theme.fg("dim", "and a task: helpers share the work, and you can watch them talk here.")}`,
		];
		lines.push(line, ...help.flatMap(row => wrap(row, Math.max(1, width - 2)).map(text => ({ text: `  ${text}` }))));
		while (lines.length < height - 1) lines.push({ text: "" });
		return [
			...lines.slice(0, height - 1),
			{ text: truncate(`  ${theme.style("strong", theme.fg("accent", "esc"))} ${theme.fg("dim", "back")}`, width) },
		];
	}

	const add = (pane: SwarmPane, rows: number, alone: boolean): void => {
		const { heading: head, lines: body } = section(paint, pane, rows, alone);
		lines.push({ text: truncate(head, width), item: `pane:${pane}` });
		for (let row = 0; row < rows; row++) lines.push(body[row] ?? { text: "", item: `pane:${pane}` });
	};
	const panes = stack(model, height, lines.length);
	if (panes) {
		model.shown = panes.map(([pane]) => pane);
		for (const [pane, rows] of panes) {
			lines.push(line);
			add(pane, rows, false);
		}
	} else {
		const ruled = height >= RULES_MIN_ROWS;
		model.shown = [
			...(model.hasOverview ? (["overview"] as const) : []),
			"roster",
			"posts",
			...(model.messageShown ? (["message"] as const) : []),
		];
		if (ruled) lines.push(line);
		add(model.pane, height - lines.length - 1 - (ruled ? 3 : 1), true);
		if (!ruled) return [...lines, { text: hintLine(paint) }];
	}
	lines.push(line, { text: truncate(statusLine(paint), width) }, { text: hintLine(paint) });
	return lines;
}

defineRolePainter("col", SWARM_BOARD_ROLE, (node, cx: PaintContext): Block => {
	const { model } = termOf<{ model: SwarmPanesModel }>(node);
	if (!model) return EMPTY_BLOCK;
	const width = Math.max(0, Math.floor(cx.width));
	const height = Math.max(0, Math.floor(model.terminalRows()));
	if (width < 8 || height < 6) return compact(model, width, height);
	const lines = paintBoard({ theme: cx.theme, model, width, now: model.now(), hyperlinks: cx.hyperlinks }, height);
	const hits: Hit[] = [];
	for (const [row, line] of lines.entries())
		if (line.item !== undefined) hits.push({ row, col: 0, width, height: 1, node, item: line.item });
	return { rows: lines.map(line => padTo(line.text, width)), hits };
});

/** The pane a hit belongs to and what in it was hit. */
function target(item: string): { pane: SwarmPane; key?: string } | undefined {
	const at = item.indexOf(":");
	const key = item.slice(at + 1);
	switch (item.slice(0, at)) {
		case "pane":
			return { pane: key as SwarmPane };
		case "member":
			return { pane: "roster", key };
		case "post":
			return { pane: "posts", key };
		case "overview":
			return { pane: "overview", key };
	}
	return undefined;
}

defineRoleWidget("col", SWARM_BOARD_ROLE, {
	mouse(node, mouse, _at, _cx, hit) {
		const { model } = termOf<{ model: SwarmPanesModel }>(node);
		if (!model || mouse.action !== "press" || hit.item === undefined) return false;
		const over = target(hit.item);
		if (!over) return false;
		if (mouse.button === "wheel-up" || mouse.button === "wheel-down") {
			model.scrollBy(over.pane, mouse.button === "wheel-up" ? -WHEEL_LINES : WHEEL_LINES);
			return true;
		}
		if (mouse.button !== "left") return false;
		const focused = model.pane === over.pane;
		model.focus(over.pane);
		if (over.key === undefined) return true;
		// A click selects a row; a click on the selected row opens it, as pickers do.
		if (over.pane === "roster") {
			if (focused && model.member?.name === over.key) model.openMember();
			else model.selectMember(over.key);
		} else if (over.pane === "posts") {
			if (focused && String(model.post?.seq) === over.key) model.toggleExpanded();
			else model.selectSeq(Number(over.key));
		} else if (model.selectOverview(over.key)) model.runAction();
		return true;
	},
});
