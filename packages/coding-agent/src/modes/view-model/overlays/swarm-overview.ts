/**
 * The swarm's Overview in a few rows: the goal, what needs attention, and one
 * row per group of work. The narrator's `view.json` leads; without one the
 * coordinator's `plan.json` is read against the roster and the posts.
 */
import { reportedState } from "../../../swarm/display";
import type { SwarmBoardState } from "./swarm-board-types";
import type { NarratorState, SwarmPlan } from "./swarm-view-model";

export type OverviewState = "attention" | "failed" | "blocked" | "working" | "review" | "waiting" | "done";

export interface OverviewItem {
	readonly state: OverviewState;
	readonly title: string;
	readonly note: string;
}

export interface SwarmOverview {
	readonly goal: string;
	readonly line: string;
	readonly done: number;
	readonly total: number;
	readonly blocked: number;
	/** The last post a narrator's view covers, and whether newer posts exist. */
	readonly asOf?: number;
	readonly stale: boolean;
	readonly items: readonly OverviewItem[];
}

const STREAM_STATES: Readonly<Record<NarratorState, OverviewState>> = {
	queued: "waiting",
	active: "working",
	blocked: "blocked",
	review: "review",
	done: "done",
	failed: "failed",
};

/** The state of a group: the most pressing of its tasks' states, `done` only when all are. */
const PRESSING: readonly OverviewState[] = ["failed", "blocked", "review", "working", "waiting", "done"];

function mostPressing(states: readonly OverviewState[]): OverviewState {
	return PRESSING.find(state => states.includes(state)) ?? "waiting";
}

function taskState(state: SwarmBoardState, name: string): OverviewState {
	const member = state.members.find(candidate => candidate.name === name);
	const report = reportedState(state.posts.findLast(post => post.agent === name)?.text ?? "");
	if (report === "done" || member?.state === "killed") return "done";
	if (member?.error || report === "error") return "failed";
	if (report === "blocked" || report === "stuck") return "blocked";
	if (member?.state === "working") return "working";
	return report === "review" ? "review" : "waiting";
}

function planItems(state: SwarmBoardState, plan: SwarmPlan): { items: OverviewItem[]; states: OverviewState[] } {
	const states: OverviewState[] = [];
	const items = plan.threads.map((thread): OverviewItem => {
		const tasks = thread.tasks.map(name => ({ name, state: taskState(state, name) }));
		states.push(...tasks.map(task => task.state));
		const current = mostPressing(tasks.map(task => task.state));
		const names = tasks.filter(task => task.state === current).map(task => task.name);
		return {
			state: current,
			title: thread.title,
			note: current === "done" ? "done" : `${current}: ${names.join(", ")}`,
		};
	});
	return { items, states };
}

/** The Overview's summary rows; an empty board has its title as the goal. */
export function swarmOverview(state: SwarmBoardState): SwarmOverview {
	const { view, plan } = state;
	const goal = view?.goal ?? plan?.goal;
	let items: OverviewItem[] = [];
	let states: OverviewState[] = [];
	if (view) {
		const streams = new Map(view.workstreams.map(stream => [stream.id, stream]));
		states = view.workstreams.map(stream => STREAM_STATES[stream.state]);
		items = view.threads
			? view.threads.map(thread => {
					const own = thread.workstreams.flatMap(id => streams.get(id) ?? []);
					const current = mostPressing(own.map(stream => STREAM_STATES[stream.state]));
					return { state: current, title: thread.title, note: thread.now ?? thread.goal ?? current };
				})
			: view.workstreams.map(stream => ({
					state: STREAM_STATES[stream.state],
					title: stream.short?.title ?? stream.title,
					note: stream.short?.line ?? stream.note ?? stream.owners.join(", "),
				}));
		const urgent = view.attention.filter(item => item.kind !== "fyi");
		items.unshift(
			...urgent.map((item): OverviewItem => ({
				state: "attention",
				title: item.short?.title ?? item.title,
				note: item.short?.line ?? item.why ?? "",
			})),
		);
	} else if (plan) ({ items, states } = planItems(state, plan));
	return {
		goal: goal?.title ?? state.title,
		line: goal?.line ?? "",
		done: states.filter(current => current === "done").length,
		total: states.length,
		blocked: states.filter(current => current === "blocked").length,
		...(view ? { asOf: view.as_of_seq } : {}),
		stale: view !== undefined && view.as_of_seq < state.head,
		items,
	};
}
