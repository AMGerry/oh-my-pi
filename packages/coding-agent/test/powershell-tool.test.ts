import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import {
	POWERSHELL_ARGS,
	parsePowerShellCommandLine,
	resolvePowerShellHost,
} from "@oh-my-pi/pi-coding-agent/exec/powershell";
import { createToolCommandHandler } from "@oh-my-pi/pi-coding-agent/exec/tool-command-host";
import type { Tool, ToolSession } from "@oh-my-pi/pi-coding-agent/tools";
import { PowerShellTool } from "@oh-my-pi/pi-coding-agent/tools/powershell";
import { resolveToolCommand, type ToolCommandState } from "@oh-my-pi/pi-coding-agent/tools/tool-commands";

const WIN = { env: { ProgramFiles: "C:\\Program Files", SystemRoot: "C:\\Windows" }, exists: () => false };

/** Base64 of a script as UTF-16LE, the `-EncodedCommand` wire format. */
function encodeCommand(script: string): string {
	return Buffer.from(script, "utf16le").toString("base64");
}

describe("parsePowerShellCommandLine", () => {
	const cwd = "C:\\work";
	const parse = (argv: string[], stdin = "") => parsePowerShellCommandLine(argv, { cwd, stdin });

	it("leaves the tool's own command-line forms to the schema parser", () => {
		for (const argv of [[], ["Get-Date"], ["--command", "Get-Date"], ["-h"], ["-j", "{}"]]) {
			expect(parse(argv)).toBeUndefined();
		}
	});

	it("turns powershell.exe command lines into a script run in the shell's directory", () => {
		// Switches are no-ops, value flags consume their value, prefixes and short aliases resolve,
		// and -Command takes every remaining word, as powershell.exe does.
		expect(parse(["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", "Get-Date", "-Format", "o"])).toEqual({
			command: "Get-Date -Format o",
			cwd,
		});
		expect(parse(["-nop", "-noni", "-ep", "RemoteSigned", "-c", "1+1"])).toEqual({ command: "1+1", cwd });
		// Without -Command, the first bare word starts the command.
		expect(parse(["-NoLogo", "Write-Output", "x"])).toEqual({ command: "Write-Output x", cwd });
		expect(parse(["-Command", "-"], "Get-Date\n")).toEqual({ command: "Get-Date\n", cwd });
		expect(parse(["-NoProfile", "-EncodedCommand", encodeCommand("Write-Output 'é'")])).toEqual({
			command: "Write-Output 'é'",
			cwd,
		});
		expect(parse(["-File", "scripts\\a b.ps1", "-Name", "it's", "-Force"])).toEqual({
			command: "& 'C:\\work\\scripts\\a b.ps1' -Name 'it''s' -Force; exit $LASTEXITCODE",
			cwd,
		});
	});

	it("rejects flags and lines it cannot honour", () => {
		expect(() => parse(["-NoExit", "-Command", "1"])).toThrow(/`-NoExit` is not supported/);
		expect(() => parse(["-OutputFormat", "XML", "-Command", "1"])).toThrow(/not supported; output is text/);
		expect(() => parse(["-no", "-Command", "1"])).toThrow(/ambiguous flag `-no`/);
		expect(() => parse(["-Bogus"])).toThrow(/unknown flag `-Bogus`/);
		expect(() => parse(["-NoProfile"])).toThrow(/missing a script/);
		expect(() => parse(["-EncodedCommand", "not base64!"])).toThrow(/base64-encoded UTF-16LE/);
	});
});

describe.skipIf(process.platform !== "win32")("powershell as a bash tool command", () => {
	let shellCwd: string;

	beforeEach(async () => {
		shellCwd = await fs.mkdtemp(path.join(os.tmpdir(), "omp-pwsh-cli-"));
	});

	afterEach(async () => {
		await fs.rm(shellCwd, { recursive: true, force: true });
	});

	function run(argv: string[]) {
		const session = { cwd: os.tmpdir() } as unknown as ToolSession;
		const tool: Tool = PowerShellTool.createIf(session)!;
		const toolCommands: ToolCommandState = {
			tools: new Map([[tool.name, tool]]),
			mountedNames: new Set([tool.name]),
			builtInNames: new Set(),
			isActive: () => false,
			resolve: name => resolveToolCommand(toolCommands, name),
		};
		const handler = createToolCommandHandler({
			session: {
				cwd: os.tmpdir(),
				hasUI: false,
				getSessionFile: () => null,
				getSessionSpawns: () => "*",
				settings: Settings.isolated({}),
				toolCommands,
				isToolActive: name => name === "bash",
			},
			toolCallId: "call",
		});
		return handler({ name: "powershell", argv, cwd: shellCwd, stdin: "" });
	}

	it("runs `powershell -NoProfile -Command` in the shell's directory instead of rejecting the flag", async () => {
		const reply = await run(["-NoProfile", "-Command", "(Get-Location).Path"]);
		expect(reply.exitCode).toBe(0);
		expect(reply.stdout).toContain(shellCwd);
	});

	it("runs `powershell -File` with the script's parameters bound", async () => {
		await Bun.write(path.join(shellCwd, "greet.ps1"), 'param($Name, $Count)\nWrite-Output "hi $Name x$Count"\n');
		const reply = await run(["-ExecutionPolicy", "Bypass", "-File", "greet.ps1", "-Name", "it's me", "-Count", "2"]);
		expect(reply).toMatchObject({ exitCode: 0, stdout: "hi it's me x2\n" });
	});
});

function textOf(result: { content: Array<{ type: string; text?: string }> }): string {
	return result.content
		.filter(part => part.type === "text")
		.map(part => part.text ?? "")
		.join("\n");
}

describe("resolvePowerShellHost", () => {
	it("prefers pwsh on PATH, then the PowerShell 7 install directory", () => {
		expect(resolvePowerShellHost({ ...WIN, which: name => (name === "pwsh.exe" ? "C:\\pwsh.exe" : null) })).toBe(
			"C:\\pwsh.exe",
		);
		expect(
			resolvePowerShellHost({
				...WIN,
				which: () => null,
				exists: target => target.endsWith("PowerShell\\7\\pwsh.exe"),
			}),
		).toBe("C:\\Program Files\\PowerShell\\7\\pwsh.exe");
	});

	it("falls back to Windows PowerShell in System32, and reports absence", () => {
		expect(
			resolvePowerShellHost({
				...WIN,
				which: () => null,
				exists: target => target.endsWith("System32\\WindowsPowerShell\\v1.0\\powershell.exe"),
			}),
		).toBe("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
		expect(resolvePowerShellHost({ ...WIN, which: () => null })).toBeUndefined();
	});
});

describe("powershell tool", () => {
	const session = { cwd: process.cwd() } as unknown as ToolSession;

	it.skipIf(process.platform !== "win32")("is offered on Windows and runs argv, not a shell", async () => {
		const tool = PowerShellTool.createIf(session);
		expect(tool).not.toBeNull();
		// The host is invoked with these flags and the script as ONE argument, so
		// nothing can expand `$` on the way (the bash tool's failure mode).
		expect([...POWERSHELL_ARGS]).toEqual(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command"]);

		const result = await tool!.execute("powershell-test", {
			command:
				"Write-Output 'héllo €'; $env:OMP_PROBE='passed'; for($i=0;$i -lt 2;$i++){ \"n=$i probe=$env:OMP_PROBE\" }",
		});
		const output = textOf(result);
		expect(output).toContain("héllo €");
		expect(output).toContain("n=0 probe=passed");
		expect(output).toContain("n=1 probe=passed");
		expect(result.details?.exitCode).toBe(0);
	});

	it.skipIf(process.platform !== "win32")("keeps leading param blocks, using statements and error lines intact", async () => {
		const tool = PowerShellTool.createIf(session)!;
		const run = async (command: string): Promise<string> => textOf(await tool.execute("powershell-test", { command }));
		expect(await run("# note\nparam([string]$who = 'du')\n\"hi $who\"")).toContain("hi du");
		expect(await run("using namespace System.Text\n[StringBuilder]::new('built').ToString()")).toContain("built");
		expect(await run("$x = 1\ntry { throw 'x' } catch { \"line $($_.InvocationInfo.ScriptLineNumber)\" }")).toContain("line 2");
	});

	it.skipIf(process.platform !== "win32")("reports a nonzero exit without throwing", async () => {
		const tool = PowerShellTool.createIf(session)!;
		const result = await tool.execute("powershell-test", { command: "exit 3" });
		expect(result.details?.exitCode).toBe(3);
		expect(result.isError).toBe(true);
	});

	it.skipIf(process.platform !== "win32")("rejects a missing working directory", async () => {
		const tool = PowerShellTool.createIf(session)!;
		await expect(tool.execute("powershell-test", { command: "1", cwd: "no-such-directory-xyz" })).rejects.toThrow(
			/Working directory does not exist/,
		);
	});
});
