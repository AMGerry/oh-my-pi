# powershell

> Run a PowerShell script through the installed PowerShell host on Windows.

## Source

- Entry: `packages/coding-agent/src/tools/powershell.ts`
- Host discovery, flags and `powershell.exe` command-line parsing: `packages/coding-agent/src/exec/powershell.ts`
- Model-facing prompt: `packages/coding-agent/src/prompts/tools/powershell.md`

## Input and availability

| Field | Type | Meaning |
| --- | --- | --- |
| `command` | string | The script, passed to the host as one `-Command` argument |
| `timeout` | number, optional | Seconds before the process is killed; default 300, clamped to 1–3600 |
| `cwd` | string, optional | Working directory; relative paths resolve against the session's |

The tool is discoverable, exec-approved and present on Windows when a host exists: `pwsh.exe` on `PATH`, then the PowerShell 7 install directory, then Windows PowerShell 5.1. Its description names the host it found.

## Behavior

- The host runs with `-NoProfile -NonInteractive -ExecutionPolicy Bypass` in a hidden process, spawned directly with argv, so `$variables` and backticks reach PowerShell as written.
- Output is UTF-8 on every console code page. A script that opens with `using`, `param` or an attribute runs exactly as written and its output follows the console's code page.
- `powershell -Command …`, `-EncodedCommand` and `-File` typed as a `bash` tool command are parsed into this tool's input.

## Result

The text is standard output and standard error in arrival order, up to 50 KiB. `details` holds `wallTimeMs`, `exitCode`, and `timedOut` or `truncated` when they apply. A nonzero exit code or a timeout marks the result as an error.

## Errors

An empty `command`, a missing working directory, a cancelled call and a machine with no PowerShell host raise `ToolError`.
