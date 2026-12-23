import { type } from "@oh-my-pi/omptype";
import type { AgentTool, AgentToolContext, AgentToolResult, AgentToolUpdateCallback } from "@oh-my-pi/pi-agent-core";
import type { OutputMeta } from "./output-meta-format";
import { ToolError } from "./tool-errors";
import { prompt } from "@oh-my-pi/pi-utils";
import * as fs from "node:fs";
import {
	POWERSHELL_ARGS,
	parsePowerShellCommandLine,
	powerShellEdition,
	resolvePowerShellHost,
	utf8PowerShellScript,
} from "../exec/powershell";
import powershellDescription from "../prompts/tools/powershell.md" with { type: "text" };
import type { ToolSession } from ".";
import { resolveToCwd } from "./path-utils";
import { toolResult } from "./tool-result";

const powershellSchema = type({
	command: type("string").describe(
		prompt.render("PowerShell script to run. Passed to the host as one -Command argument."),
	),
	"timeout?": type("number").describe("Seconds before the process is killed. Default 300, clamped to 1-3600."),
	"cwd?": type("string").describe("Working directory; relative paths resolve against the session cwd."),
});

export type PowerShellParams = typeof powershellSchema.infer;

export interface PowerShellToolDetails {
	/** Process exit code, absent when the run was killed or never started. */
	exitCode?: number;
	/** The deadline expired and the process was killed. */
	timedOut?: boolean;
	/** Output exceeded the inline cap and the tail was dropped. */
	truncated?: boolean;
	wallTimeMs: number;
	/** Truncation and limit metadata shared with the bash tool renderers. */
	meta?: OutputMeta;
}

/** Inline output cap, matching the bash tool's spill threshold. */
const MAX_OUTPUT_CHARS = 50 * 1024;
const DEFAULT_TIMEOUT_SEC = 300;
const MAX_TIMEOUT_SEC = 3600;

/**
 * Runs a PowerShell script through a PowerShell host, spawned directly with
 * argv.
 *
 * The `bash` tool executes the embedded POSIX shell, which cannot parse
 * PowerShell at all (`Get-ChildItem` is an unknown command, `@{…}` is a syntax
 * error) and expands `$variables` inside a double-quoted `-Command` payload
 * before pwsh could see them. Handing the script to a process as a single
 * argument removes both failure modes: no shell ever parses it.
 */
export class PowerShellTool implements AgentTool<typeof powershellSchema, PowerShellToolDetails> {
	readonly name = "powershell";
	readonly approval = "exec" as const;
	readonly label = "PowerShell";
	readonly summary = "Run a PowerShell command (Windows)";
	readonly description: string;
	readonly parameters = powershellSchema;
	readonly strict = true;
	readonly loadMode = "discoverable";

	constructor(
		private readonly session: ToolSession,
		host: string,
	) {
		this.description = prompt.render(powershellDescription, powerShellEdition(host));
	}

	/** PowerShell is a Windows-only surface, and only when a host exists. */
	static createIf(session: ToolSession): PowerShellTool | null {
		if (process.platform !== "win32") return null;
		const host = resolvePowerShellHost();
		return host ? new PowerShellTool(session, host) : null;
	}

	/** `powershell -NoProfile -Command '…'` and the other `powershell.exe` forms, typed as a bash tool command. */
	nativeCommandLine(argv: readonly string[], context: { cwd: string; stdin: string }): PowerShellParams | undefined {
		return parsePowerShellCommandLine(argv, context);
	}

	async execute(
		_toolCallId: string,
		params: PowerShellParams,
		signal?: AbortSignal,
		_onUpdate?: AgentToolUpdateCallback<PowerShellToolDetails>,
		_context?: AgentToolContext,
	): Promise<AgentToolResult<PowerShellToolDetails>> {
		const host = resolvePowerShellHost();
		if (!host) throw new ToolError("PowerShell is not installed: no pwsh.exe or powershell.exe on PATH.");
		const command = typeof params.command === "string" ? params.command.trim() : "";
		if (!command) throw new ToolError("command is required.");
		const cwd = params.cwd ? resolveToCwd(params.cwd, this.session.cwd) : this.session.cwd;
		const stat = await fs.promises.stat(cwd).catch(() => undefined);
		if (!stat?.isDirectory()) throw new ToolError(`Working directory does not exist: ${cwd}`);
		const timeoutSec = Math.min(
			Math.max(Number.isFinite(params.timeout) ? (params.timeout as number) : DEFAULT_TIMEOUT_SEC, 1),
			MAX_TIMEOUT_SEC,
		);

		const startedAt = performance.now();
		let output = "";
		let truncated = false;
		let timedOut = false;
		const append = (text: string): void => {
			if (!text) return;
			if (output.length >= MAX_OUTPUT_CHARS) {
				truncated = true;
				return;
			}
			output += text;
			if (output.length > MAX_OUTPUT_CHARS) {
				output = output.slice(0, MAX_OUTPUT_CHARS);
				truncated = true;
			}
		};
		const drain = async (stream: ReadableStream<Uint8Array>): Promise<void> => {
			const decoder = new TextDecoder();
			for await (const chunk of stream) append(decoder.decode(chunk, { stream: true }));
			append(decoder.decode());
		};

		if (signal?.aborted) throw new ToolError("Command cancelled");
		const child = Bun.spawn({
			cmd: [host, ...POWERSHELL_ARGS, utf8PowerShellScript(command)],
			cwd,
			env: { ...process.env },
			stdin: "ignore",
			stdout: "pipe",
			stderr: "pipe",
			windowsHide: true,
		});
		const timer = setTimeout(() => {
			timedOut = true;
			child.kill();
		}, timeoutSec * 1000);
		const onAbort = (): void => {
			child.kill();
		};
		signal?.addEventListener("abort", onAbort, { once: true });

		let exitCode: number | undefined;
		try {
			const readers = [
				drain(child.stdout as ReadableStream<Uint8Array>),
				drain(child.stderr as ReadableStream<Uint8Array>),
			];
			exitCode = await child.exited;
			await Promise.all(readers);
		} finally {
			clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
		}

		const wallTimeMs = Math.round(performance.now() - startedAt);
		const notes: string[] = [];
		if (timedOut) notes.push(`[Command timed out after ${timeoutSec} seconds]`);
		if (truncated) notes.push(`[output truncated at ${MAX_OUTPUT_CHARS / 1024} KiB]`);
		const text = [output.trimEnd(), ...notes].filter(part => part.length > 0).join("\n\n") || "(no output)";
		const details: PowerShellToolDetails = { wallTimeMs };
		if (exitCode !== undefined) details.exitCode = exitCode;
		if (timedOut) details.timedOut = true;
		if (truncated) details.truncated = true;

		const builder = toolResult(details).content([{ type: "text", text }]);
		if (timedOut || (exitCode !== undefined && exitCode !== 0)) builder.error();
		return builder.done();
	}
}
