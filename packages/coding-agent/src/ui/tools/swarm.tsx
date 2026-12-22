/** @jsxImportSource @oh-my-pi/pi-tui */
/**
 * Swarm board tools: `swarm`, `swarm_post`, `swarm_read`, `swarm_wait` and
 * `swarm_schedule` share one compact card grammar.
 *
 * Each call is a frameless `Swarm …` head (target, meta, note) over word-wrapped
 * rows: the roster, the posts read, the post and its delivery receipts, the
 * schedules. The call and its result merge into one card; the result card
 * replaces the call's once a payload arrives. Results are validated against the
 * shapes the tools return (`src/swarm/tools/*`); anything else draws an
 * `unverified result` card, refusals and `isError` results an error card.
 * Board links (`swarm://…`) are drawn as `[board]` and every escape or control
 * character is dropped before anything reaches a row.
 *
 * A `swarm_wait` that started executing is parked on the board: its view is
 * `passive` (note `parked`), which the tool block shows as pending with no
 * clock until its result arrives.
 *
 * The terminal's folded card is one line saying what the call did, `Swarm(Spawned
 * worker @parser)`; its words are {@link SwarmTerm.summary}. Terminal look:
 * `swarm` (`src/ui/styles/tools/swarm.ts`), from `term.swarm`.
 */
import { type } from "@oh-my-pi/omptype";
import { formatCount } from "@oh-my-pi/pi-utils";
import { flattenLine } from "@oh-my-pi/pi-tui/text/sanitize";
import { modelLabel } from "../../swarm/display";
import { cleanText } from "./agent-common";
import type { ToolPresenter, ToolResult, ToolView, ToolViewState } from "./contract";
import { registerToolPresenter } from "./registry";

export type SwarmToolName = "swarm" | "swarm_post" | "swarm_read" | "swarm_wait" | "swarm_schedule";

export const SWARM_TOOL_LABELS: Readonly<Record<SwarmToolName, string>> = {
	swarm: "Swarm",
	swarm_post: "Swarm post",
	swarm_read: "Swarm read",
	swarm_wait: "Swarm wait",
	swarm_schedule: "Swarm schedule",
};

/** Rows a collapsed card shows, its head included. */
export const SWARM_COLLAPSED_LINES = 4;
/** Characters of a summary: more than any terminal is wide. */
const SUMMARY_CHARS = 1_000;
/** Longest error message a card draws. */
const ERROR_CHARS = 4_096;

const sequence = type("0 <= number.integer <= 9007199254740991");
const argsSchema = type({
	"action?": "string",
	"name?": "string",
	"title?": "string",
	"model?": "string",
	"text?": "string",
	"channel?": "string",
	"since?": sequence,
	"mentionsOnly?": "boolean",
	"status?": "boolean",
	"cron?": "string",
	"daemon?": "boolean",
	"id?": "string",
	"role?": "string",
	"n?": sequence,
	"tasks?": "string[]",
	"op?": "string",
});
type SwarmArgs = typeof argsSchema.infer;
const envelopeSchema = type({ "action?": "string", "error?": "string", "result?": "unknown", "snapshot?": "unknown" });
const memberSchema = type({
	name: "string",
	state: "'working' | 'waiting' | 'stopped' | 'killed'",
	model: "string",
	role: "string",
	"unread?": sequence,
	"error?": "string",
});
const snapshotSchema = type({
	title: "string",
	head: sequence,
	members: memberSchema.array(),
	"added?": "string[]",
	"killed?": "string[]",
	"retainedBranches?": "string[]",
	"retainedWorkspaces?": "string[]",
	"models?": type({ model: "string", name: "string" }).array(),
	"channels?": { "[string]": "unknown" },
});
const postSchema = type({ seq: sequence, agent: "string", text: "string", "channel?": "string" });
const readSchema = type({
	messages: postSchema.array(),
	head: sequence,
	lastReadSeq: sequence,
	"interrupted?": "boolean",
});
const postResultSchema = type({
	post: postSchema,
	head: sequence,
	lastReadSeq: sequence,
	receipts: type({
		name: "string",
		outcome: "'injected' | 'woken' | 'revived' | 'failed'",
		"error?": "string",
	}).array(),
});
const taskSchema = type({
	id: "string",
	owner: "string",
	cron: "string",
	nextFire: "string",
	daemon: "boolean",
	running: "boolean",
	"error?": "string",
});
const scheduleSchema = type({ "id?": "string", "task?": taskSchema, "tasks?": taskSchema.array() }).narrow(
	value => Boolean(value.id) || value.task !== undefined || value.tasks !== undefined,
);
const BOARD_LINK = /swarm:\/\/[^\s<>\])"']*/gi;

/** One card's facts, before cleaning. */
interface SwarmCard {
	title: string;
	/** What the call does or did, in a few words. */
	summary: string;
	/** The body says something the summary leaves out. */
	more: boolean;
	target?: string;
	meta: string[];
	rows: string[];
	note?: string;
	error?: boolean;
	passive?: boolean;
}

/** Where a board call stands, as the terminal's dot shows it. */
export type SwarmCardStatus = "running" | "done" | "error" | "cancelled";

/** What the terminal look draws besides the head (`term.swarm`). */
export interface SwarmTerm {
	/** The folded card's words: `Spawned worker @parser`. */
	readonly summary: string;
	/** Unfolding shows more than the summary tells. */
	readonly more: boolean;
	/** Body rows; a row may hold several lines. */
	readonly rows: readonly string[];
	/** The rows are an error message. */
	readonly error: boolean;
}

/** The phase facts a card depends on. */
type CardState = Pick<ToolViewState, "isPartial" | "executionStarted" | "cancelled">;

/** Text as a card draws it: escapes and controls dropped, tabs expanded, board links as `[board]`. */
function scrub(text: string): string {
	return cleanText(text).replace(BOARD_LINK, "[board]");
}

/** A cleaned copy of `card` (the caller's data stays as it was). */
function cleanCard(card: SwarmCard): SwarmCard {
	return {
		...card,
		title: scrub(card.title),
		summary: flattenLine(scrub(card.summary.slice(0, SUMMARY_CHARS))),
		target: card.target === undefined ? undefined : scrub(card.target),
		meta: card.meta.map(scrub),
		rows: card.rows.map(scrub),
		note: card.note === undefined ? undefined : scrub(card.note),
	};
}

/** Where a call stands, as its summary words it. */
type Phase = "running" | "done" | "failed";

/** `Spawning …`, `Spawned …` or `Could not spawn …`. */
function phrase(phase: Phase, [base, running, done]: readonly [string, string, string], rest: string): string {
	const verb = phase === "running" ? running : phase === "done" ? done : `Could not ${base}`;
	return rest ? `${verb} ${rest}` : verb;
}

const atName = (name: string): string => `@${name}`;
const channelName = (name: string): string => `#${name.replace(/^#/, "")}`;

/** A call in a few words, from its arguments alone. */
function summarizeCall(name: SwarmToolName, args: SwarmArgs, phase: Phase): string {
	switch (name) {
		case "swarm": {
			const target = args.name ? atName(args.name) : "";
			switch (args.action) {
				case "add": {
					const count = args.tasks?.length ?? args.n ?? 1;
					const role = args.role ?? "worker";
					const who = count > 1 ? `${formatCount(role, count)} ${target}` : `${role} ${target}`;
					return phrase(phase, ["spawn", "Spawning", "Spawned"], who.trim());
				}
				case "status":
					return phrase(phase, ["read", "Reading", "Read"], "swarm status");
				case "models":
					return phrase(phase, ["list", "Listing", "Listed"], "swarm models");
				case "setup":
					return phrase(phase, ["choose", "Choosing", "Chose"], "swarm models");
				case "title":
					return phrase(phase, ["title", "Titling", "Titled"], args.title ? `swarm "${args.title}"` : "swarm");
				case "kill":
					return phrase(phase, ["stop", "Stopping", "Stopped"], target || "a member");
				case "model":
					return phrase(
						phase,
						["switch", "Switching", "Switched"],
						`${target || "itself"}${args.model ? ` to ${modelLabel(args.model)}` : ""}`,
					);
				case "channel": {
					const channel = args.channel ? channelName(args.channel) : "channel";
					const member = target || "itself";
					switch (args.op) {
						case "create":
							return phrase(phase, ["create", "Creating", "Created"], channel);
						case "archive":
							return phrase(phase, ["archive", "Archiving", "Archived"], channel);
						case "subscribe":
							return phrase(phase, ["add", "Adding", "Added"], `${member} to ${channel}`);
						case "unsubscribe":
							return phrase(phase, ["remove", "Removing", "Removed"], `${member} from ${channel}`);
						default:
							return phrase(phase, ["list", "Listing", "Listed"], "channels");
					}
				}
				default:
					return phrase(phase, ["update", "Updating", "Updated"], "swarm");
			}
		}
		case "swarm_post":
			return phrase(phase, ["post", "Posting", "Posted"], `to ${channelName(args.channel ?? "main")}`);
		case "swarm_read": {
			const where = args.channel === "*" ? "all channels" : args.channel ? channelName(args.channel) : "swarm board";
			return phrase(phase, ["read", "Reading", "Read"], args.status ? "swarm status" : where);
		}
		case "swarm_wait": {
			const what = args.mentionsOnly === false ? "a new post" : "a mention";
			return phrase(phase, ["wait", "Waiting", "Waited"], `for ${what}`);
		}
		case "swarm_schedule":
			switch (args.action) {
				case "create":
					return phrase(
						phase,
						["schedule", "Scheduling", "Scheduled"],
						`a check-in${args.cron ? ` ${args.cron}` : ""}`,
					);
				case "kill":
					return phrase(phase, ["cancel", "Cancelling", "Cancelled"], "a scheduled check-in");
				default:
					return phrase(phase, ["list", "Listing", "Listed"], "scheduled check-ins");
			}
	}
}

function callCard(name: SwarmToolName, input: unknown, state: CardState): SwarmCard {
	const args: SwarmArgs = argsSchema.allows(input) ? input : {};
	const card: SwarmCard = {
		title: SWARM_TOOL_LABELS[name],
		summary: summarizeCall(name, args, "running"),
		more: false,
		meta: [],
		rows: [],
	};
	switch (name) {
		case "swarm":
			card.target = [args.action, args.name ?? args.title ?? args.channel].filter(Boolean).join(" ");
			if (args.model) card.meta.push(args.model);
			if (args.n !== undefined || args.tasks)
				card.meta.push(formatCount("member", args.tasks?.length ?? args.n ?? 0));
			if (args.op) card.meta.push(args.op);
			break;
		case "swarm_post":
			card.target = args.channel ?? "main";
			if (args.text) card.rows.push(args.text);
			break;
		case "swarm_read":
			card.target = args.status ? "members" : (args.channel ?? "main");
			if (args.since !== undefined) card.meta.push(`after #${args.since}`);
			break;
		case "swarm_wait":
			card.target = args.since === undefined ? undefined : `after #${args.since}`;
			card.meta.push(args.mentionsOnly === false ? "any post" : "mentions");
			card.passive = state.executionStarted && state.cancelled !== true;
			if (card.passive) card.note = "parked";
			break;
		case "swarm_schedule":
			card.target = [args.action, args.cron ?? args.id].filter(Boolean).join(" ");
			if (args.daemon) card.meta.push("daemon");
			break;
	}
	return card;
}

function resultCard(name: SwarmToolName, result: ToolResult, input: unknown, state: CardState): SwarmCard {
	const card = callCard(name, input, state);
	const args: SwarmArgs = argsSchema.allows(input) ? input : {};
	const details = envelopeSchema.allows(result.details) ? result.details : undefined;
	let payload: unknown = details?.snapshot ?? details?.result;
	let failure = details?.error;
	const content = result.content
		.filter(block => block.type === "text")
		.map(block => block.text ?? "")
		.join("\n");
	if (payload === undefined) {
		try {
			payload = JSON.parse(content);
		} catch {
			payload = undefined;
		}
	}
	if (envelopeSchema.allows(payload)) failure ??= payload.error;
	if (failure || result.isError) {
		card.error = true;
		card.summary = summarizeCall(name, args, "failed");
		card.passive = false;
		card.note = undefined;
		card.rows = [(failure || content || "Swarm call failed").slice(0, ERROR_CHARS)];
		return card;
	}
	if (state.isPartial && payload === undefined) return card;
	card.summary = summarizeCall(name, args, "done");
	card.passive = false;
	card.note = undefined;
	card.rows = [];
	if ((name === "swarm" || name === "swarm_read") && snapshotSchema.allows(payload)) {
		card.target = payload.title;
		card.meta = [`#${payload.head}`, formatCount("member", payload.members.length)];
		if (payload.models) {
			card.meta.push(formatCount("model", payload.models.length));
			card.rows = payload.models.map(model => `${model.model} · ${model.name}`);
		} else {
			card.rows = payload.members.map(
				member =>
					`${member.name} · ${member.state} · ${member.model}${member.unread ? ` · ${member.unread} unread` : ""}${member.error ? ` · ${member.error}` : ""}`,
			);
		}
		if (name === "swarm_read" || args.action === "status") card.summary += ` (board #${payload.head})`;
		if (payload.added && payload.added.length > 1) {
			const who = `${formatCount(args.role ?? "worker", payload.added.length)} ${payload.added.map(atName).join(", ")}`;
			card.summary = phrase("done", ["spawn", "Spawning", "Spawned"], who);
		}
		// A title, a spawn or a kill says it all; a roster or a list is worth opening.
		card.more = name === "swarm_read" || !["add", "kill", "title", "model"].includes(args.action ?? "");
		if (payload.added?.length) card.meta.push(`added ${payload.added.join(", ")}`);
		if (payload.killed?.length) card.meta.push(`killed ${payload.killed.join(", ")}`);
		if (payload.channels) card.rows.push(`Channels: ${Object.keys(payload.channels).join(", ")}`);
		if (payload.retainedBranches?.length || payload.retainedWorkspaces?.length) card.more = true;
		if (payload.retainedBranches?.length) card.rows.push(`Retained branches: ${payload.retainedBranches.join(", ")}`);
		if (payload.retainedWorkspaces?.length)
			card.rows.push(`Retained workspaces: ${payload.retainedWorkspaces.join(", ")}`);
	} else if ((name === "swarm_read" || name === "swarm_wait") && readSchema.allows(payload)) {
		card.meta = [
			formatCount("post", payload.messages.length),
			`read #${payload.lastReadSeq}`,
			`head #${payload.head}`,
		];
		card.rows = payload.messages.map(
			post => `#${post.seq} ${post.agent}${post.channel ? ` · ${post.channel}` : ""}\n${post.text}`,
		);
		const where = args.channel && args.channel !== "*" ? ` in ${channelName(args.channel)}` : "";
		card.summary =
			payload.messages.length === 0
				? `${name === "swarm_wait" ? "Stopped waiting, no new posts" : "No new posts"}${where}`
				: `${name === "swarm_wait" ? "Got" : "Read"} ${formatCount("post", payload.messages.length)}${where} (board #${payload.head})`;
		card.more = payload.messages.length > 0;
		if (payload.interrupted) card.note = "interrupted";
	} else if (name === "swarm_post" && postResultSchema.allows(payload)) {
		card.target = `#${payload.post.seq} ${payload.post.agent}`;
		card.meta = [payload.post.channel ?? "main", formatCount("recipient", payload.receipts.length)];
		card.rows = [
			payload.post.text,
			...payload.receipts.map(
				receipt => `${receipt.name} · ${receipt.outcome}${receipt.error ? ` · ${receipt.error}` : ""}`,
			),
		];
		card.summary = `Posted #${payload.post.seq}: ${payload.post.text}`;
		card.more = true;
		const failed = payload.receipts.filter(receipt => receipt.outcome === "failed");
		if (failed.length) {
			card.note = "delivery failed";
			card.summary = `Posted #${payload.post.seq}, not delivered to ${failed.map(receipt => atName(receipt.name)).join(", ")}: ${payload.post.text}`;
		}
	} else if (name === "swarm_schedule" && scheduleSchema.allows(payload)) {
		const tasks = payload.tasks ?? (payload.task ? [payload.task] : []);
		card.meta = [formatCount("schedule", tasks.length)];
		if (args.action === "list") card.summary = `Listed ${formatCount("scheduled check-in", tasks.length)}`;
		card.more = tasks.length > 0;
		if (payload.id && !tasks.length) card.target = `killed ${payload.id}`;
		card.rows = tasks.map(
			task =>
				`${task.owner} · ${task.cron} · next ${task.nextFire}${task.daemon ? " · daemon" : ""}${task.running ? " · running" : ""}${task.error ? ` · ${task.error}` : ""}\n${task.id}`,
		);
	} else {
		card.note = "unverified result";
		card.more = true;
		card.rows = ["The result format could not be validated."];
	}
	return card;
}

/** A cleaned card as the `tool` node's head and word-wrapped body rows. */
function cardView(card: SwarmCard): ToolView {
	const style = card.error ? "error" : "dim";
	const term: SwarmTerm = {
		summary: card.summary,
		more: card.more,
		rows: card.rows,
		error: card.error === true,
	};
	return {
		head: {
			title: card.title,
			...(card.target ? { target: card.target } : {}),
			targetKind: "text",
			meta: card.meta,
			...(card.note ? { note: card.note } : {}),
		},
		body:
			card.rows.length > 0
				? card.rows.map((row, index) => <text key={`r${index}`} spans={[{ s: style, t: row }]} wrap="word" />)
				: undefined,
		...(card.error ? { tone: "error" as const } : {}),
		preview: { lines: SWARM_COLLAPSED_LINES },
		inline: true,
		passive: card.passive === true,
		term: { look: "swarm", swarm: term },
	};
}

function swarmPresenter(name: SwarmToolName): ToolPresenter {
	return {
		inline: true,
		merge: true,
		activity: (args, state) => {
			const target = cleanCard(callCard(name, args, state)).target;
			return target ? { label: SWARM_TOOL_LABELS[name], detail: target } : { label: SWARM_TOOL_LABELS[name] };
		},
		call: (args, state) => cardView(cleanCard(callCard(name, args, state))),
		result: (result, state, args) => cardView(cleanCard(resultCard(name, result, args, state))),
	};
}

/** The presenters of the five board tools, by wire name. */
export const swarmPresenters: Readonly<Record<SwarmToolName, ToolPresenter>> = {
	swarm: swarmPresenter("swarm"),
	swarm_post: swarmPresenter("swarm_post"),
	swarm_read: swarmPresenter("swarm_read"),
	swarm_wait: swarmPresenter("swarm_wait"),
	swarm_schedule: swarmPresenter("swarm_schedule"),
};

for (const name of Object.keys(swarmPresenters) as SwarmToolName[]) registerToolPresenter(name, swarmPresenters[name]);

/**
 * One board read as a read group row: its label (target · meta · note, from
 * the args while pending), the few words the terminal's row says, its posts as
 * content, and whether it failed.
 */
export function summarizeSwarmRead(
	args: unknown,
	result?: ToolResult,
): { label: string; summary: string; content: string; error: boolean } {
	const state: CardState = { isPartial: false, executionStarted: false };
	const card = cleanCard(result ? resultCard("swarm_read", result, args, state) : callCard("swarm_read", args, state));
	const label = [card.target, ...card.meta, card.note].filter(Boolean).join(" · ");
	return {
		label: label || "Board",
		summary: card.summary,
		content: card.rows.join("\n"),
		error: card.error === true,
	};
}
