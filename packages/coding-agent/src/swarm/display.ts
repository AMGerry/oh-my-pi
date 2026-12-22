/**
 * How swarm facts read on screen, shared by the board and the tray: model
 * labels, member states, post times and ages, and when a swarm is done.
 */
import { MAX_THINKING_SUFFIX_OPTIONS, splitThinkingSuffix } from "../config/model-selector";

/** The member facts display rules read; live snapshots and board projections both carry them. */
export interface MemberFacts {
	readonly name: string;
	readonly role: string;
	readonly state: "working" | "waiting" | "stopped" | "killed";
	readonly error?: string;
}

/** The post facts display rules read. */
export interface PostFacts {
	readonly agent: string;
	readonly text: string;
}

const LEVEL_LABELS: Readonly<Record<string, string>> = { xhigh: "XHigh" };

/** `provider/org/model:xhigh` as `model (XHigh)`. */
export function modelLabel(model: string): string {
	const { base, level } = splitThinkingSuffix(model, -1, MAX_THINKING_SUFFIX_OPTIONS);
	const name = base.slice(base.lastIndexOf("/") + 1) || base;
	if (!level) return name;
	return `${name} (${LEVEL_LABELS[level] ?? `${level[0]!.toUpperCase()}${level.slice(1)}`})`;
}

/** The word a member's state shows as. A coordinator between turns waits for posts and for the user. */
export function stateLabel(member: MemberFacts): "failed" | MemberFacts["state"] {
	if (member.state === "killed") return "killed";
	if (member.error && member.state !== "working") return "failed";
	if (member.role === "coordinator" && member.state === "stopped") return "waiting";
	return member.state;
}

function twoDigits(value: number): string {
	return String(value).padStart(2, "0");
}

/** Local `HH:MM` (or `HH:MM:SS`) of an ISO time; empty when it does not parse. */
export function clockTime(time: string, seconds = false): string {
	const date = new Date(time);
	if (Number.isNaN(date.getTime())) return "";
	const clock = `${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}`;
	return seconds ? `${clock}:${twoDigits(date.getSeconds())}` : clock;
}

/** `just now`, `6m ago`, `2h ago`, `3d ago`; empty when `time` does not parse. */
export function postAge(time: string, now: number): string {
	const at = Date.parse(time);
	if (Number.isNaN(at)) return "";
	const minutes = Math.floor(Math.max(0, now - at) / 60_000);
	if (minutes < 1) return "just now";
	if (minutes < 60) return `${minutes}m ago`;
	const hours = Math.floor(minutes / 60);
	return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
}

const REPORT = /(?:^|\s)\[(done|blocked|stuck|error|review)\]/i;

/** The `[done]`, `[blocked]`, … marker a post reports with. */
export function reportedState(text: string): string | undefined {
	return REPORT.exec(text)?.[1]?.toLowerCase();
}

/** Members that do the swarm's tasks: workers and reviewers, not its coordinator, narrator or monitor. */
export function doesTasks(member: Pick<MemberFacts, "role">): boolean {
	return member.role === "worker" || member.role === "reviewer";
}

/**
 * Every task is finished: each worker and reviewer is killed, or idle with `[done]` in its last post,
 * and the coordinator is idle too.
 */
export function swarmDone(members: readonly MemberFacts[], posts: readonly PostFacts[]): boolean {
	const workers = members.filter(doesTasks);
	if (workers.length === 0) return false;
	if (members.some(member => member.role === "coordinator" && member.state === "working")) return false;
	return workers.every(member => {
		if (member.state === "killed") return true;
		if (member.state === "working" || member.error) return false;
		const last = posts.findLast(post => post.agent === member.name);
		return last !== undefined && reportedState(last.text) === "done";
	});
}
