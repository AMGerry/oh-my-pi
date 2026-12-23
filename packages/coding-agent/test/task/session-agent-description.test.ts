import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { type AgentDefinition, TaskTool } from "@oh-my-pi/pi-coding-agent/task";
import * as discoveryModule from "@oh-my-pi/pi-coding-agent/task/discovery";
import { SWARM_MEMBER_AGENT } from "@oh-my-pi/pi-coding-agent/swarm/context";
import { getBundledAgent } from "@oh-my-pi/pi-coding-agent/task/agents";
import type { ToolSession } from "@oh-my-pi/pi-coding-agent/tools";

const tagged = (name: string, selector: string): AgentDefinition => ({
	name,
	description: `Pinned to ${selector}.`,
	systemPrompt: "You are a task agent.",
	model: [selector],
	source: "bundled",
});

function createTool(getSessionAgents: () => AgentDefinition[], advertisedSessionAgents?: () => AgentDefinition[]) {
	const session = {
		cwd: "/tmp/omp-session-agent-description",
		hasUI: false,
		settings: Settings.isolated(),
		getSessionFile: () => null,
		getSessionSpawns: () => "*",
		getSessionAgents,
		advertisedSessionAgents,
	};
	return TaskTool.create(session as unknown as ToolSession);
}

describe("task description session agents", () => {
	beforeEach(() => {
		const task: AgentDefinition = { name: "task", description: "General", systemPrompt: "", source: "bundled" };
		vi.spyOn(discoveryModule, "discoverAgents").mockResolvedValue({ agents: [task], projectAgentsDir: null });
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("lists the frozen surface and stays byte-identical when a later tag lands", async () => {
		const live = [tagged("m1", "b/y")];
		const tool = await createTool(
			() => live,
			() => [tagged("m1", "b/y")],
		);
		expect(tool.description).toContain("`m1`");
		expect(tool.description).toContain("b/y");

		// A mid-session registration only reaches the live set; the description is part of the provider
		// tool prefix, and mutating it would drop the prompt cache for the whole turn.
		const frozen = tool.description;
		live.push(tagged("m2", "c/w"));
		expect(tool.description).toBe(frozen);
	});

	it("falls back to the live set when the embedder has no prompt surface", async () => {
		const live: AgentDefinition[] = [];
		const tool = await createTool(() => live);
		expect(tool.description).not.toContain("`m1`");
		live.push(tagged("m1", "b/y"));
		expect(tool.description).toContain("`m1`");
	});
});

describe("task description and the bundled swarm member agent", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("leaves the member agent out of the roster, from discovery and from the session's agents, and lists a user agent named swarm", async () => {
		const member = getBundledAgent(SWARM_MEMBER_AGENT);
		if (!member) throw new Error("The bundled swarm member agent must exist");
		const userAgent: AgentDefinition = {
			name: "swarm",
			description: "The user's own swarm persona",
			systemPrompt: "You are my swarm persona.",
			source: "user",
		};
		const task: AgentDefinition = {
			name: "task",
			description: "General-purpose task agent",
			systemPrompt: "",
			source: "bundled",
		};
		vi.spyOn(discoveryModule, "discoverAgents").mockResolvedValue({
			agents: [task, member, userAgent],
			projectAgentsDir: null,
		});
		const tool = await createTool(() => [tagged(SWARM_MEMBER_AGENT, "b/y"), tagged("m1", "b/y")]);

		expect(tool.description).toContain("- `task`: General-purpose task agent");
		expect(tool.description).toContain("- `swarm`: The user's own swarm persona");
		expect(tool.description).toContain("- `m1` (configured models: `b/y`;");
		expect(tool.description).not.toContain(`\`${SWARM_MEMBER_AGENT}\``);
		expect(tool.description).not.toContain(member.description);
	});

	it("keeps the member agent bundled under its own name, so a user agent named swarm never shadows it", () => {
		expect(SWARM_MEMBER_AGENT).toBe("swarm-member");
		expect(getBundledAgent(SWARM_MEMBER_AGENT)).toMatchObject({ name: "swarm-member", source: "bundled" });
		expect(getBundledAgent("swarm")).toBeUndefined();
	});
});
