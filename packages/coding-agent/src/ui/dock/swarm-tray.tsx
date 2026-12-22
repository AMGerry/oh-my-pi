/** @jsxImportSource @oh-my-pi/pi-tui */
/**
 * The swarm tray: this session's running swarm, right under the prompt (text
 * terminals only; a Tern host has its own tray).
 *
 * ```
 * > ● Swarm(Parser rewrite)  lexer: @verify Ready for review · 23 posts · alt+s board · alt+x dismiss
 *   ● Agent(worker: lexer)  Running the parser tests · 6m38s
 *   ↓ 9 more
 * ```
 *
 * The swarm's row carries its latest post (`Done` once every task is
 * finished); below it the members at work, at most {@link TRAY_MEMBERS} of
 * them, with what each is doing and for how long.
 *
 * Down from an empty prompt steps into the rows and Enter opens the selected
 * one: the board, or that member's conversation. The composer keeps the focus,
 * so typing anything else goes back to the prompt. A click opens a row too.
 * Terminal look: `src/ui/styles/dock/swarm-tray.ts`.
 */
import { effect, type JSXNode, type KeyEvent, onCleanup, signal } from "@oh-my-pi/pi-tui";
import { getKeybindings } from "../../config/keybindings/keybindings";
import type { ObservableSession } from "../../task/session-observer-registry";
import { SWARM_TOOL_LABELS } from "../tools/swarm";
import { previewCall } from "./subagents";
import "../styles/dock";

/** Member rows the tray shows at once. */
export const TRAY_MEMBERS = 4;

/** The swarm's own row. */
export interface SwarmTraySwarm {
	readonly title: string;
	readonly posts: number;
	readonly latest?: { readonly agent: string; readonly text: string };
	readonly state: "working" | "idle" | "done";
	/** Members whose last turn failed. */
	readonly failed: number;
}

/** One member at work. */
export interface SwarmTrayMember {
	/** Registry id: what opening the row focuses. */
	readonly id: string;
	readonly name: string;
	readonly role: string;
	readonly activity?: string;
	/** Epoch ms its turn started. */
	readonly startedAt?: number;
}

/** What the tray shows; the interactive mode feeds it from the board and the observer registry. */
export class SwarmTrayModel {
	readonly swarm = signal<SwarmTraySwarm | undefined>(undefined);
	readonly members = signal<readonly SwarmTrayMember[]>([]);
	readonly boardKey = signal<string | undefined>(undefined);
	readonly dismissKey = signal<string | undefined>(undefined);
	/** The row the keys are on: 0 the swarm, then its members; undefined while they are on the prompt. */
	readonly selected = signal<number | undefined>(undefined);
	/** First member row shown. */
	readonly offset = signal(0);
	onOpenBoard: (() => void) | undefined;
	onOpenMember: ((id: string) => void) | undefined;
	/** The dismiss key: hide the tray. */
	onDismiss: (() => void) | undefined;

	/** Feed new facts, keeping the selection on the member it was on. */
	set(swarm: SwarmTraySwarm | undefined, members: readonly SwarmTrayMember[]): void {
		const selected = this.selected.peek();
		if (selected !== undefined) {
			const id = this.members.peek()[selected - 1]?.id;
			const at = members.findIndex(member => member.id === id);
			this.selected.set(!swarm ? undefined : selected === 0 ? 0 : Math.max(0, at + 1));
		}
		this.swarm.set(swarm);
		this.members.set(members);
		this.offset.set(Math.max(0, Math.min(this.offset.peek(), members.length - TRAY_MEMBERS)));
	}

	/** Open row `index`. */
	open(index: number): void {
		this.selected.set(undefined);
		if (index === 0) this.onOpenBoard?.();
		else {
			const member = this.members.peek()[index - 1];
			if (member) this.onOpenMember?.(member.id);
		}
	}

	/** A key the composer was about to take, `empty` while it holds no draft; true when the tray used it. */
	onKey(key: KeyEvent, empty: boolean): boolean {
		if (!this.swarm.peek() || key.kind === "release") return false;
		if (getKeybindings().matches(key, "app.swarm.dismiss")) {
			this.onDismiss?.();
			return true;
		}
		const selected = this.selected.peek();
		if (selected === undefined) {
			if (!empty || key.id !== "down") return false;
			this.#select(0);
			return true;
		}
		switch (key.id) {
			case "down":
				this.#select(Math.min(this.members.peek().length, selected + 1));
				return true;
			case "up":
				if (selected === 0) this.selected.set(undefined);
				else this.#select(selected - 1);
				return true;
			case "enter":
				this.open(selected);
				return true;
			case "escape":
				this.selected.set(undefined);
				return true;
		}
		this.selected.set(undefined);
		return false;
	}

	#select(index: number): void {
		this.selected.set(index);
		if (index === 0) return;
		const member = index - 1;
		const offset = this.offset.peek();
		if (member < offset) this.offset.set(member);
		else if (member >= offset + TRAY_MEMBERS) this.offset.set(member - TRAY_MEMBERS + 1);
	}
}

/** What a member's run is doing now, in a few words. */
export function memberActivity(session: ObservableSession | undefined): string | undefined {
	const progress = session?.progress;
	if (!session || progress?.status !== "running") return undefined;
	const streaming = progress.streaming;
	const call = previewCall(session);
	if (!call || (!call.live && streaming))
		return progress.stage ?? (streaming?.kind === "text" ? "Writing" : "Thinking");
	const board = Object.entries(SWARM_TOOL_LABELS).find(([name]) => name === call.tool)?.[1];
	if (board) return board;
	const intent = progress.currentTool
		? progress.currentToolIntent
		: streaming?.kind === "call"
			? streaming.intent
			: progress.recentTools[0]?.intent;
	if (!call.detail) return call.tool;
	return intent ? call.detail : `${call.tool}: ${call.detail}`;
}

/** See the module docs. */
export function SwarmTray(props: { readonly model: SwarmTrayModel }): JSXNode {
	const model = props.model;
	const now = signal(Date.now());
	effect(() => {
		if (!model.swarm() || model.members().length === 0) return;
		now.set(Date.now());
		const timer = setInterval(() => now.set(Date.now()), 1_000);
		timer.unref?.();
		onCleanup(() => clearInterval(timer));
	});
	return () =>
		model.swarm() && (
			<col
				role="omp.hud.swarm"
				term={() => ({ tray: model, now: now() })}
				onAction={act => {
					if (act.startsWith("swarm.open=")) model.open(Number(act.slice("swarm.open=".length)));
				}}
			/>
		);
}
