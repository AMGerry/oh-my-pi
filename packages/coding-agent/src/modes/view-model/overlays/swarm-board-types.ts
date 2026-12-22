import type { NarratorView, SwarmPlan } from "./swarm-view-model";

export type SwarmBoardTab = "board" | "members" | "overview";

export interface SwarmBoardPost {
	readonly seq: number;
	readonly agent: string;
	readonly text: string;
	readonly time: string;
	readonly channel?: string;
	/** Lowercase names the post addresses; channels keep their `#`. */
	readonly mentions?: readonly string[];
	/** The post addresses every member. */
	readonly all?: boolean;
	/** `brief`: the assignment a member was added with. */
	readonly kind?: "brief";
}

export interface SwarmBoardMember {
	readonly name: string;
	readonly agentId: string;
	readonly role: "coordinator" | "worker" | "reviewer" | "narrator" | "monitor";
	readonly state: "working" | "waiting" | "stopped" | "killed";
	readonly model: string;
	readonly unread: number;
	readonly lastReadSeq: number;
	readonly lastPostSeq: number;
	readonly lastPostTime: string | null;
	readonly wakeMode: "mentions" | "any" | null;
	readonly waitSince: number | null;
	readonly channels: readonly string[];
	readonly error?: string;
}

/** Read-only projection of one board and its optional narrator documents. */
export interface SwarmBoardState {
	readonly id: string;
	readonly title: string;
	readonly head: number;
	readonly members: readonly SwarmBoardMember[];
	readonly posts: readonly SwarmBoardPost[];
	readonly view?: NarratorView;
	readonly plan?: SwarmPlan;
	readonly error?: string;
	readonly viewError?: string;
	readonly planError?: string;
	readonly customPageRevision?: string;
	readonly customPageError?: string;
}
