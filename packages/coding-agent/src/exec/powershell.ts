/**
 * PowerShell host discovery for the `powershell` tool.
 *
 * The `bash` tool always runs the embedded POSIX (brush) shell, so PowerShell
 * syntax must never be handed to it: a cmdlet is an unknown command, `@{…}` is a
 * parse error, and `$var`/backticks inside a double-quoted `pwsh -Command`
 * payload are expanded by the POSIX shell before pwsh ever sees them. The
 * `powershell` tool therefore spawns a PowerShell host directly with argv — no
 * shell parses the script, so nothing can rewrite it on the way.
 */
import * as fs from "node:fs";
import * as path from "node:path";

/** Process-scoped flags for a non-interactive, policy-bypassed PowerShell run. */
export const POWERSHELL_ARGS = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command"] as const;

/**
 * `script` with its output switched to UTF-8: a host otherwise writes redirected output in the console's code page.
 * The switch shares the script's first line, so error positions keep their line numbers. A script opening with
 * `using`, `param` or an attribute runs as written, because PowerShell requires those first.
 */
export function utf8PowerShellScript(script: string): string {
	const code = script.replace(/^(?:\s+|#(?!>)[^\n]*(?:\n|$)|<#[\s\S]*?#>)+/, "");
	if (/^(?:using\s|param\s*\(|\[[A-Za-z.]+\s*\([^\]]*\)\]\s*(?:param|\[))/i.test(code)) return script;
	return `try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch {}; ${script}`;
}

/** Display facts about a resolved host executable. */
export type PowerShellEdition = {
	/** Executable file name, e.g. `powershell.exe`. */
	executable: string;
	/** `PowerShell 7` or `Windows PowerShell 5.1`. */
	name: string;
	/** Windows PowerShell 5.1 lacks PowerShell 7 syntax such as `&&`, `||`, `?:` and `??`. */
	windowsPowerShell: boolean;
};

export function powerShellEdition(host: string): PowerShellEdition {
	const executable = path.win32.basename(host);
	const windowsPowerShell = !executable.toLowerCase().startsWith("pwsh");
	return { executable, name: windowsPowerShell ? "Windows PowerShell 5.1" : "PowerShell 7", windowsPowerShell };
}

/** `powershell` tool arguments parsed from a `powershell.exe` command line. */
export type PowerShellCommandLine = { command: string; cwd: string };

interface PowerShellParameter {
	name: string;
	/** Short forms besides unique prefixes, which Windows PowerShell also accepts. */
	aliases: readonly string[];
	kind: "switch" | "ignored-value" | "text-format" | "command" | "encoded-command" | "file" | "unsupported";
}

/**
 * `powershell.exe` 5.1 parameters. Every run is already profile-free, non-interactive and
 * policy-bypassed in a hidden process, so those switches and values change nothing.
 */
const POWERSHELL_PARAMETERS: readonly PowerShellParameter[] = [
	{ name: "Command", aliases: ["c"], kind: "command" },
	{ name: "EncodedCommand", aliases: ["e", "ec"], kind: "encoded-command" },
	{ name: "File", aliases: [], kind: "file" },
	{ name: "ExecutionPolicy", aliases: ["ep"], kind: "ignored-value" },
	{ name: "WindowStyle", aliases: [], kind: "ignored-value" },
	{ name: "InputFormat", aliases: ["if"], kind: "text-format" },
	{ name: "OutputFormat", aliases: ["of"], kind: "text-format" },
	{ name: "NoProfile", aliases: [], kind: "switch" },
	{ name: "NonInteractive", aliases: [], kind: "switch" },
	{ name: "NoLogo", aliases: [], kind: "switch" },
	{ name: "Sta", aliases: [], kind: "switch" },
	{ name: "Mta", aliases: [], kind: "switch" },
	{ name: "NoExit", aliases: [], kind: "unsupported" },
	{ name: "Version", aliases: [], kind: "unsupported" },
	{ name: "PSConsoleFile", aliases: [], kind: "unsupported" },
	{ name: "ConfigurationName", aliases: [], kind: "unsupported" },
];

const SUPPORTED_FLAGS = POWERSHELL_PARAMETERS.filter(parameter => parameter.kind !== "unsupported")
	.map(parameter => `-${parameter.name}`)
	.join(", ");

function resolvePowerShellParameter(flag: string): PowerShellParameter {
	const key = flag.slice(1).toLowerCase();
	const exact = POWERSHELL_PARAMETERS.find(
		parameter => parameter.name.toLowerCase() === key || parameter.aliases.includes(key),
	);
	if (exact) return exact;
	const prefixed = POWERSHELL_PARAMETERS.filter(parameter => parameter.name.toLowerCase().startsWith(key));
	if (prefixed.length === 1) return prefixed[0]!;
	if (prefixed.length > 1) {
		throw new Error(`ambiguous flag \`${flag}\` (${prefixed.map(parameter => `-${parameter.name}`).join(", ")})`);
	}
	throw new Error(`unknown flag \`${flag}\`; Windows PowerShell flags accepted here: ${SUPPORTED_FLAGS}`);
}

function flagValue(argv: readonly string[], index: number, flag: string): string {
	const value = argv[index];
	if (value === undefined) throw new Error(`flag \`${flag}\` requires a value`);
	return value;
}

/** Script text, with `-` read from the piped stdin as Windows PowerShell does. */
function scriptText(text: string, flag: string, stdin: string): string {
	const script = text === "-" ? stdin : text;
	if (!script.trim()) throw new Error(`flag \`${flag}\` requires a script`);
	return script;
}

/** Single-quoted PowerShell literal; PowerShell also closes single quotes on U+2018–U+201B. */
function quotePowerShell(text: string): string {
	return `'${text.replace(/['‘-‛]/g, "$&$&")}'`;
}

/**
 * `-File` as a `-Command` script: the path resolves against the shell's directory, `-Name` tokens
 * stay parameter names, and an `exit N` in the script still becomes the process exit code.
 */
function fileScript(file: string, args: readonly string[], cwd: string): string {
	const scriptArgs = args.map(arg => (/^-[A-Za-z_]\w*:?$/.test(arg) ? arg : quotePowerShell(arg)));
	return `& ${[quotePowerShell(path.resolve(cwd, file)), ...scriptArgs].join(" ")}; exit $LASTEXITCODE`;
}

function decodeEncodedCommand(value: string, flag: string): string {
	if (value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
		throw new Error(`\`${flag}\` expects the script as base64-encoded UTF-16LE`);
	}
	return scriptText(Buffer.from(value, "base64").toString("utf16le"), flag, "");
}

/**
 * Translate a Windows PowerShell (`powershell.exe` 5.1) command line into `powershell` tool
 * arguments, so `powershell -NoProfile -Command '…'` typed in the bash tool runs instead of
 * failing on its flags. The script runs in the shell's directory, like a child process would.
 * Returns `undefined` unless the line starts with a single-dash flag, which leaves the tool's own
 * `--command`, `-h` and `-j` forms to the schema parser. Throws on flags it cannot honour.
 */
export function parsePowerShellCommandLine(
	argv: readonly string[],
	context: { cwd: string; stdin: string },
): PowerShellCommandLine | undefined {
	const first = argv[0];
	if (!first || !/^-[^-]/.test(first) || first === "-h" || first === "-j") return undefined;
	const { cwd, stdin } = context;
	for (let index = 0; index < argv.length; index++) {
		const argument = argv[index]!;
		if (argument === "-" || !argument.startsWith("-")) {
			// Without -Command or -File, Windows PowerShell runs the remaining words as the command.
			return { command: scriptText(argv.slice(index).join(" "), "-Command", stdin), cwd };
		}
		const parameter = resolvePowerShellParameter(argument);
		switch (parameter.kind) {
			case "switch":
				break;
			case "ignored-value":
				flagValue(argv, ++index, argument);
				break;
			case "text-format": {
				const format = flagValue(argv, ++index, argument);
				if (format.toLowerCase() !== "text")
					throw new Error(`\`${argument} ${format}\` is not supported; output is text`);
				break;
			}
			case "command":
				return { command: scriptText(argv.slice(index + 1).join(" "), argument, stdin), cwd };
			case "encoded-command": {
				const extra = argv[index + 2];
				if (extra !== undefined) throw new Error(`unexpected argument \`${extra}\` after \`${argument}\``);
				return { command: decodeEncodedCommand(flagValue(argv, index + 1, argument), argument), cwd };
			}
			case "file": {
				const file = flagValue(argv, index + 1, argument);
				const args = argv.slice(index + 2);
				if (file === "-") return { command: scriptText(file, argument, stdin), cwd };
				return { command: fileScript(file, args, cwd), cwd };
			}
			case "unsupported":
				throw new Error(`\`${argument}\` is not supported: each run is one non-interactive script`);
		}
	}
	throw new Error("missing a script: pass -Command '<script>', -File <path> or -EncodedCommand <base64>");
}

export interface PowerShellHostProbe {
	which?: (name: string) => string | null | undefined;
	exists?: (target: string) => boolean;
	env?: Record<string, string | undefined>;
}

/**
 * Host discovery in the documented order: `pwsh` on PATH, the PowerShell 7
 * install directory, then Windows PowerShell on PATH and in `System32`.
 */
export function resolvePowerShellHost(probe: PowerShellHostProbe = {}): string | undefined {
	const which = probe.which ?? ((name: string) => Bun.which(name));
	const exists = probe.exists ?? ((target: string) => fs.existsSync(target));
	const env = probe.env ?? Bun.env;

	for (const name of ["pwsh.exe", "pwsh"]) {
		const hit = which(name);
		if (hit) return hit;
	}
	const programFiles = env.ProgramFiles ?? env.PROGRAMFILES;
	if (programFiles) {
		const candidate = path.join(programFiles, "PowerShell", "7", "pwsh.exe");
		if (exists(candidate)) return candidate;
	}
	for (const name of ["powershell.exe", "powershell"]) {
		const hit = which(name);
		if (hit) return hit;
	}
	const systemRoot = env.SystemRoot ?? env.SYSTEMROOT;
	if (systemRoot) {
		const candidate = path.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
		if (exists(candidate)) return candidate;
	}
	return undefined;
}
