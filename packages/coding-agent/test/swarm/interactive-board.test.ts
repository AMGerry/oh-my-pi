/**
 * The swarm board inside the real interactive mode on an in-memory terminal: opening it (Alt+S,
 * `/swarm board`, a painted `swarm://` link), live updates, Escape back to the composer, a member's
 * conversation and back, `/swarm <task>`, the `swarm.enabled` gate, the custom page and its navigation
 * back into the board, and the swarm tray under the composer.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { Agent } from "@oh-my-pi/pi-agent-core";
import type { UiNode } from "@oh-my-pi/pi-tui";
import { routedLinkSchemes } from "@oh-my-pi/pi-tui/term/painters/md";
import { TempDir } from "@oh-my-pi/pi-utils";
import { ModelRegistry } from "../../src/config/model-registry";
import { resetSettingsForTest, Settings } from "../../src/config/settings";
import { InteractiveMode } from "../../src/modes/interactive-mode";
import { cfgTuiMouse } from "../../src/modes/settings";
import { AgentRegistry } from "../../src/registry/agent-registry";
import { AgentSession } from "../../src/session/agent-session";
import { AuthStorage } from "../../src/session/auth-storage";
import { SessionManager } from "../../src/session/session-manager";
import { executeBuiltinSlashCommand } from "../../src/slash-commands/builtin-registry";
import { BoardStore } from "../../src/swarm/board-store";
import { SwarmRuntime } from "../../src/swarm/runtime";
import { cfgSwarmBoardTab, cfgSwarmEnabled } from "../../src/swarm/settings";
import type { SwarmPanesModel } from "../../src/ui/overlays/panels/swarm-panes";
import { termOf } from "../../src/ui/styles/panels/common";
import { initTheme } from "../../src/ui/theme/service";
import { EventBus } from "../../src/utils/event-bus";
import * as externalOpener from "../../src/utils/open";
import { TASK_SUBAGENT_PROGRESS_CHANNEL } from "../../src/task/session-observer-registry";
import { createModeTerminal, type ModeTerminal, pressKey, renderRows } from "../helpers/mode-terminal";
import { addWorker, makeMember, SWARM_CAPABILITIES } from "./fixtures";

let directory: TempDir;
let auth: AuthStorage;
let session: AgentSession;
let mode: InteractiveMode;
let term: ModeTerminal;
let runtime: SwarmRuntime;
let store: BoardStore;
let bus: EventBus;

const actor = { id: "test-swarm", name: "coordinator", agentId: "coordinator-agent" };

beforeAll(() => {
	initTheme();
});
beforeEach(async () => {
	resetSettingsForTest();
	directory = TempDir.createSync("@omp-swarm-ui-");
	await Settings.init({ inMemory: true, cwd: directory.path() });
	auth = await AuthStorage.create(path.join(directory.path(), "auth.db"));
	const models = new ModelRegistry(auth);
	const model = models.find("anthropic", "claude-sonnet-4-5");
	if (!model) throw new Error("The test model must be registered");
	const sessions = SessionManager.create(directory.path(), directory.path());
	session = new AgentSession({
		agent: new Agent({ initialState: { model, systemPrompt: ["UI test"], tools: [], messages: [] } }),
		sessionManager: sessions,
		settings: Settings.isolated(),
		modelRegistry: models,
	});
	const artifacts = sessions.getArtifactsDir();
	if (!artifacts) throw new Error("The test session must have an artifacts directory");
	store = BoardStore.create(path.join(artifacts, "swarm"), {
		id: "test-swarm",
		title: "UI proof",
		coordinator: makeMember("coordinator-agent", { role: "coordinator", wakeMode: null }),
		capabilities: { ...SWARM_CAPABILITIES, customPage: true },
	});
	runtime = SwarmRuntime.local();
	runtime.open(store.dir);
	term = createModeTerminal({ columns: 80, rows: 24 });
	bus = new EventBus();
	mode = new InteractiveMode(session, "test", () => {}, undefined, undefined, bus, term.frame);
	await mode.init({ suppressWelcomeIntro: true });
	void mode.getUserInput();
	await term.settle();
});
afterEach(async () => {
	vi.useRealTimers();
	mode?.stop();
	await mode?.shell.stop();
	term?.dispose();
	await session?.dispose();
	SwarmRuntime.resetGlobalForTests();
	AgentRegistry.resetGlobalForTests();
	auth?.close();
	vi.restoreAllMocks();
	directory?.removeSync();
	resetSettingsForTest();
});

/** Poll `ready` in real time; throws with the screen after `timeoutMs`. */
async function until(ready: () => boolean, timeoutMs = 5000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!ready()) {
		if (Date.now() > deadline) throw new Error(`condition never held; viewport:\n${term.screen().join("\n")}`);
		await Bun.sleep(5);
	}
}

function findNode(root: UiNode, test: (node: UiNode) => boolean): UiNode | undefined {
	if (test(root)) return root;
	for (const child of root.children()) {
		const hit = findNode(child, test);
		if (hit) return hit;
	}
	return undefined;
}

/** The mounted board sheet's root (`key="swarm"`) among the open overlays, if any. */
function boardNode(): UiNode | undefined {
	for (const overlay of mode.shell.overlays.nodes().toReversed()) {
		const hit = findNode(overlay, node => node.key() === "swarm");
		if (hit) return hit;
	}
	return undefined;
}

function board(): UiNode {
	const node = boardNode();
	if (!node) throw new Error(`no board on screen; viewport:\n${term.screen().join("\n")}`);
	return node;
}

/**
 * The open overlay holding the board: the same layer while a board is reused. (The sheet's own
 * root is rebuilt on every update, so it is no identity.)
 */
function boardLayer(): UiNode {
	const node = board();
	const layer = mode.shell.overlays.nodes().find(overlay => findNode(overlay, candidate => candidate === node));
	if (!layer) throw new Error("the board is in no overlay");
	return layer;
}

/** The state the board draws. */
function panes(): SwarmPanesModel {
	return termOf<{ model: SwarmPanesModel }>(board()).model!;
}

const composerFocused = (): boolean => mode.shell.focused() === mode.composer.field;

describe("interactive swarm board", () => {
	it("opens with Alt+S, paints live updates, and restores the composer on Escape", async () => {
		term.press("alt+s");
		await until(() => boardNode() !== undefined);
		expect(composerFocused()).toBe(false);
		await runtime.post(actor, "Live update from the native board");
		await term.waitFor(screen => screen.join("\n").includes("Live update from the native board"));
		// Watching the board does not mark the coordinator's posts read.
		expect(BoardStore.open(store.dir, { readOnly: true }).member("coordinator").lastReadSeq).toBe(0);
		term.press("escape");
		await until(() => boardNode() === undefined);
		expect(composerFocused()).toBe(true);
		expect(mode.shell.overlays.open()).toBe(false);
	});

	it("dispatches /swarm through the real command registry and respects tab preferences", async () => {
		cfgSwarmBoardTab.set(mode.settings, "members");
		expect(await executeBuiltinSlashCommand("/swarm", { ctx: mode })).toBe(true);
		const opened = boardLayer();
		expect(panes().tab).toBe("members");
		mode.showSwarmBoard("swarm://test-swarm?tab=overview");
		expect(boardLayer()).toBe(opened);
		expect(mode.shell.overlays.nodes()).toHaveLength(1);
		expect(panes().tab).toBe("overview");
		await mode.prepareSessionSwitch();
		expect(boardNode()).toBeUndefined();
	});

	it("opens the board for `/swarm board` and a board id, and hands any other words to the agent as a task", async () => {
		for (const command of [
			"/swarm board",
			"/swarm board test-swarm",
			"/swarm test-swarm",
			"/swarm swarm://test-swarm",
		]) {
			expect(await executeBuiltinSlashCommand(command, { ctx: mode })).toBe(true);
			expect(panes().state.id, command).toBe("test-swarm");
			pressKey(mode.shell, "escape");
			expect(boardNode()).toBeUndefined();
		}
		const task = "board games need a new rules engine";
		mode.skillCommands.delete("skill:swarm");
		expect(await executeBuiltinSlashCommand(`/swarm ${task}`, { ctx: mode })).toBe(`Use a swarm: ${task}`);
		mode.skillCommands.set("skill:swarm", {
			name: "swarm",
			description: "",
			filePath: "",
			baseDir: "",
			source: "test",
		});
		expect(await executeBuiltinSlashCommand(`/swarm ${task}`, { ctx: mode })).toBe(`/skill:swarm ${task}`);
		expect(boardNode()).toBeUndefined();
	});

	it("goes to a member's conversation with o and back to the board as it was with Escape", async () => {
		addWorker(runtime.board("test-swarm"), "alice");
		const alice = { id: "test-swarm", name: "alice", agentId: "alice-agent" };
		for (const text of ["First", "Second", "Third"]) await runtime.post(alice, text);
		const viewed: string[] = [];
		let focused: string | undefined;
		vi.spyOn(mode, "focusAgentSession").mockImplementation(async id => {
			viewed.push(id);
			focused = id;
		});
		vi.spyOn(mode, "unfocusSession").mockImplementation(async () => {
			focused = undefined;
		});
		Object.defineProperty(mode, "focusedAgentId", { get: () => focused });

		mode.showSwarmBoard();
		for (const key of ["k", "p", "z", "o"]) pressKey(mode.shell, key);
		expect(viewed).toEqual(["alice-agent"]);
		expect(boardNode()).toBeUndefined();
		await until(composerFocused);
		term.press("escape");
		await until(() => boardNode() !== undefined);
		expect(focused).toBeUndefined();
		expect(panes().view()).toMatchObject({ filter: "alice", zoomed: true, seq: 2, follow: false });

		// A conversation opened some other way goes back to the chat.
		for (const _ of [1, 2, 3]) pressKey(mode.shell, "escape");
		focused = "alice-agent";
		term.press("escape");
		await until(() => focused === undefined);
		expect(boardNode()).toBeUndefined();
	});

	it("opens the live board from painted prose links, Markdown and bare", async () => {
		cfgTuiMouse.set(mode.settings, true);
		session.sessionManager.appendMessage({
			role: "assistant",
			content: [
				{
					type: "text",
					text: "[Open board](swarm://test-swarm?tab=overview)\n\nMembers: swarm://test-swarm?tab=members",
				},
			],
			api: "anthropic-messages",
			provider: "anthropic",
			model: "claude-sonnet-4-5",
			stopReason: "stop",
			usage: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			timestamp: 1,
		});
		await mode.renderInitialMessages();
		await term.waitFor(screen => screen.some(row => row.includes("Open board")));
		const row = (label: string) => term.screen().findIndex(line => line.includes(label));
		const click = (label: string) => {
			const at = row(label);
			const x = term.screen()[at]!.indexOf(label) + 1;
			term.feed(`\x1b[<0;${x + 1};${at + 1}M`);
		};
		// The label alone is drawn; the address never reaches the terminal.
		expect(term.screen()[row("Open board")]).not.toContain("swarm://");

		click("Open board");
		await until(() => boardNode() !== undefined);
		expect(panes().tab).toBe("overview");
		term.press("escape");
		await until(() => boardNode() === undefined);

		await term.waitFor(screen => screen.some(line => line.includes("swarm://test-swarm?tab=members")));
		// The chat's own frame, whose links take clicks again, follows the board's last one.
		await term.settle();
		click("swarm://test-swarm?tab=members");
		await until(() => boardNode() !== undefined);
		expect(panes().tab).toBe("members");
	});

	it("gates commands, keybindings and link routing with swarm.enabled", async () => {
		mode.showSwarmBoard();
		expect(boardNode()).toBeDefined();
		expect(routedLinkSchemes()).toContain("swarm");
		cfgSwarmEnabled.set(mode.settings, false);
		await Promise.resolve();
		expect(boardNode()).toBeUndefined();
		expect(routedLinkSchemes()).not.toContain("swarm");

		// Alt+S does nothing while swarm is off, and Alt+B is the composer's own word left.
		await until(composerFocused);
		mode.composer.setText("alpha beta");
		term.press("alt+s");
		term.press("alt+b");
		term.type("|");
		await until(() => mode.composer.text() === "alpha |beta");
		expect(boardNode()).toBeUndefined();
		await executeBuiltinSlashCommand("/swarm", { ctx: mode });
		expect(await executeBuiltinSlashCommand("/swarm fix the tests", { ctx: mode })).toBe(true);
		expect(boardNode()).toBeUndefined();
		mode.showSwarmBoard("swarm://test-swarm");
		expect(boardNode()).toBeUndefined();

		cfgSwarmEnabled.set(mode.settings, true);
		await Promise.resolve();
		expect(routedLinkSchemes()).toContain("swarm");
		term.press("alt+s");
		await until(() => boardNode() !== undefined);
	});
});

describe("interactive custom page", () => {
	it("keeps the page alive after Escape and closes it when swarm is disabled", async () => {
		fs.writeFileSync(path.join(store.dir, "view.html"), "<h2>Native custom page</h2>");
		const opened = vi.spyOn(externalOpener, "openPath").mockImplementation(() => {});
		mode.showSwarmBoard("swarm://test-swarm?tab=overview");
		pressKey(mode.shell, "o");
		const url = opened.mock.calls[0]?.[0];
		expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/page\/[a-f0-9]{48}\/$/);
		if (!url) throw new Error("Expected the custom page URL");
		expect((await fetch(url)).status).toBe(200);
		pressKey(mode.shell, "escape");
		expect(boardNode()).toBeUndefined();
		expect(composerFocused()).toBe(true);
		expect((await fetch(url)).status).toBe(200);
		mode.showSwarmBoard("swarm://test-swarm?tab=overview");
		pressKey(mode.shell, "o");
		expect(opened.mock.calls[1]?.[0]).toBe(url);
		cfgSwarmEnabled.set(mode.settings, false);
		await Promise.resolve();
		await expect(fetch(url)).rejects.toThrow();
	});

	it("opens artifact source in the bounded report viewer", () => {
		const file = path.join(path.dirname(store.dir), "example.html");
		const content = "<h1>Artifact source</h1><script>throw new Error('must remain text')</script>";
		fs.writeFileSync(file, content);
		fs.writeFileSync(
			path.join(store.dir, "view.json"),
			JSON.stringify({
				version: 1,
				as_of_seq: 0,
				updated_at: "2026-10-06T04:20:00Z",
				headline: "Artifact ready",
				phase: { label: "Review", index: 1, total: 1 },
				attention: [
					{
						id: "artifact",
						kind: "review",
						severity: "low",
						title: "Review artifact",
						refs: [{ member: "coordinator" }],
						actions: [{ type: "file", target: file, label: "Read artifact" }],
					},
				],
				workstreams: [],
				milestones: [],
				risks: [],
			}),
		);
		const report = vi.spyOn(mode, "showCommandReport");
		const opened = vi.spyOn(externalOpener, "openPath").mockImplementation(() => {});
		mode.showSwarmBoard("swarm://test-swarm?tab=overview");
		while (panes().overview[panes().overviewIndex]?.key !== "attention-artifact") pressKey(mode.shell, "j");
		pressKey(mode.shell, "enter");
		expect(report).toHaveBeenCalledTimes(1);
		const options = report.mock.calls[0]![0];
		expect(options.title).toBe("example.html");
		expect(renderRows(options.body, 80).join("\n")).toContain("Artifact source");
		expect(opened).toHaveBeenCalledTimes(0);
	});
});

describe("interactive custom page navigation", () => {
	/** Open the page from the Overview tab the way the "o" key does; its URL is the one handed to the opener. */
	async function openPage(): Promise<{ sheet: UiNode; url: string }> {
		for (const text of ["First", "Second", "Third", "Fourth"]) await runtime.post(actor, text);
		fs.writeFileSync(path.join(store.dir, "view.html"), "<h2>Native custom page</h2>");
		const opened = vi.spyOn(externalOpener, "openPath").mockImplementation(() => {});
		mode.showSwarmBoard("swarm://test-swarm?tab=overview");
		const sheet = boardLayer();
		pressKey(mode.shell, "o");
		const url = opened.mock.calls[0]?.[0];
		if (!url) throw new Error("Expected the custom page URL");
		return { sheet, url };
	}

	/** Navigate with the headers the page's Open button sends. */
	function fromPage(url: string, target: number): Promise<Response> {
		return fetch(new URL("navigate", url), {
			method: "POST",
			headers: { Origin: new URL(url).origin, "Content-Type": "application/json", "X-OMP-Swarm": "navigate" },
			body: JSON.stringify({ type: "board_post", target }),
		});
	}

	it("selects the quoted post on the open board", async () => {
		const { sheet, url } = await openPage();
		expect(panes().tab).toBe("overview");
		for (const target of [1, 3, 2]) {
			expect((await fromPage(url, target)).status).toBe(204);
			expect(boardLayer()).toBe(sheet);
			expect(panes().tab).toBe("board");
			expect(panes().post?.seq).toBe(target);
		}

		// A post that arrives while the board is open is quotable.
		await runtime.post(actor, "Fifth");
		expect((await fromPage(url, 5)).status).toBe(204);
		expect(panes().post?.seq).toBe(5);
	});

	it("reopens a board closed with Escape on the quoted post", async () => {
		const { sheet, url } = await openPage();
		mode.showSwarmBoard("swarm://test-swarm?tab=board");
		pressKey(mode.shell, "escape");
		expect(boardNode()).toBeUndefined();
		expect(composerFocused()).toBe(true);

		expect((await fromPage(url, 2)).status).toBe(204);
		const reopened = boardLayer();
		expect(reopened).not.toBe(sheet);
		expect(composerFocused()).toBe(false);
		expect(panes().tab).toBe("board");
		expect(panes().post?.seq).toBe(2);

		// The page stays usable: the next quote moves the selection on the reopened board.
		expect((await fromPage(url, 4)).status).toBe(204);
		expect(boardLayer()).toBe(reopened);
		expect(panes().post?.seq).toBe(4);
	});
});

describe("interactive swarm tray", () => {
	const alice = { id: "test-swarm", name: "alice", agentId: "alice-agent" };

	/** Register `name`'s agent as running and report what it is doing. */
	function work(name: string, intent: string, durationMs = 65_000): void {
		const id = `${name}-agent`;
		AgentRegistry.global().register({ id, displayName: name, kind: "sub", session: null, status: "running" });
		bus.emit(TASK_SUBAGENT_PROGRESS_CHANNEL, {
			index: 0,
			agent: "swarm-member",
			task: "",
			progress: {
				index: 0,
				id,
				agent: "swarm-member",
				agentSource: "bundled",
				status: "running",
				task: "",
				currentTool: "read",
				currentToolIntent: intent,
				recentTools: [],
				recentOutput: [],
				toolCount: 1,
				requests: 1,
				tokens: 1,
				cost: 0,
				durationMs,
			},
		});
	}

	/** The tray's rows on screen. */
	function tray(): string[] {
		const screen = term.screen();
		const start = screen.findIndex(line => /^[> ] [●○] Swarm\(/.test(line));
		return start < 0 ? [] : screen.slice(start);
	}

	it("shows the swarm under the prompt with its members at work, apart from the subagents list", async () => {
		addWorker(runtime.board("test-swarm"), "alice");
		addWorker(runtime.board("test-swarm"), "bob");
		work("alice", "Reading the lexer");
		await runtime.post(alice, "@bob The lexer is ready.");
		await until(() => tray().length === 2);
		expect(tray()[0]).toMatch(/^ {2}● Swarm\(UI proof\) {2}alice: @b.* · 1 post · \S+S board · \S+X dismiss$/);
		expect(tray()[1]).toMatch(/^ {2}● Agent\(worker: alice\) {2}Reading the lexer · 1m\d+s$/);
		expect(term.screen().join("\n")).not.toContain("Subagents");
		// Under the prompt: nothing of the composer follows the tray.
		expect(term.screen().at(-1)).toBe(tray().at(-1));
	});

	it("walks from an empty prompt into the rows, and gives the keys back when anything else is typed", async () => {
		const swarm = runtime.board("test-swarm");
		const names = ["a", "b", "c", "d", "e", "f"];
		for (const name of names) {
			addWorker(swarm, name);
			work(name, `Task ${name}`);
		}
		await until(() => tray().some(line => line.includes("↓ 2 more")));
		const opened = vi.spyOn(mode, "focusAgentSession").mockResolvedValue();
		for (let step = 0; step < 6; step++) term.press("down");
		await until(() => tray().some(line => line.startsWith("> ● Agent(worker: e)")));
		expect(tray().at(-1)).toBe("  ↑ 1 more  ↓ 1 more");
		term.press("enter");
		await until(() => opened.mock.calls.length === 1);
		expect(opened).toHaveBeenCalledWith("e-agent");

		term.press("down");
		await until(() => tray()[0]?.startsWith(">") === true);
		term.type("hi");
		await until(() => mode.composer.text() === "hi" && tray()[0]?.startsWith(">") === false);
		// With a draft in the prompt, Down stays the composer's.
		term.press("down");
		await term.settle();
		expect(tray()[0]?.startsWith(">")).toBe(false);
		mode.composer.setText("");
		term.press("down");
		term.press("enter");
		await until(() => boardNode() !== undefined);
	});

	it("reads Done once every worker reported, stays away once dismissed, and comes back for new work", async () => {
		addWorker(runtime.board("test-swarm"), "alice");
		await runtime.post(alice, "[done] Lexer landed.");
		await until(() => tray()[0]?.includes("Done") === true);
		term.press("alt+x");
		await until(() => tray().length === 0);
		await runtime.post(actor, "Thanks.");
		await Bun.sleep(150);
		expect(tray()).toEqual([]);
		work("alice", "Fixing the parser");
		await until(() => tray().length === 2);
	});

	it("goes away while swarm is off and shows nothing for a coordinator alone", async () => {
		await runtime.post(actor, "First");
		await Bun.sleep(150);
		expect(tray()).toEqual([]);
		addWorker(runtime.board("test-swarm"), "alice");
		await runtime.post(actor, "Second");
		await until(() => tray().length === 1);
		expect(tray()[0]).toMatch(/^ {2}○ Swarm\(UI proof\) {2}coordinator: Second/);
		cfgSwarmEnabled.set(mode.settings, false);
		await until(() => tray().length === 0);
		cfgSwarmEnabled.set(mode.settings, true);
		await until(() => tray().length === 1);
	});
});
