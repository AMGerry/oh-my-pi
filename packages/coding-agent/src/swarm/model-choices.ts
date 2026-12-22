import * as fs from "node:fs";
import * as path from "node:path";
import { type } from "@oh-my-pi/omptype";
import { getAgentDir, isEnoent } from "@oh-my-pi/pi-utils";
import { writeFileAtomicallySync } from "../utils/atomic-file";

const choicesSchema = type({ lead: "string > 0", worker: "string > 0", reviewer: "string > 0" });
export type SwarmModelChoices = typeof choicesSchema.infer;
const recordSchema = type({ choices: choicesSchema, approved: "string[]" });

function canonicalSessionFile(rootSessionFile: string): string {
	const resolved = path.resolve(rootSessionFile);
	try {
		return fs.realpathSync.native(resolved);
	} catch {
		return resolved;
	}
}

// User consent lives in the operator profile. A project, tool argument or edited board cannot grant a model.
function selectionFileForPath(agentDir: string | undefined, resolvedPath: string, swarmId: string): string {
	const key = new Bun.SHA256().update(JSON.stringify([resolvedPath, swarmId])).digest("hex");
	return path.join(agentDir ?? getAgentDir(), "swarm-models", `${key}.json`);
}

function readSelectionRecord(file: string) {
	try {
		const record: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
		return recordSchema.allows(record) ? record : undefined;
	} catch (error) {
		if (!isEnoent(error) && !(error instanceof SyntaxError)) throw error;
		return undefined;
	}
}

export function readSwarmModels(agentDir: string | undefined, rootSessionFile: string, swarmId: string) {
	const canonical = canonicalSessionFile(rootSessionFile);
	const record = readSelectionRecord(selectionFileForPath(agentDir, canonical, swarmId));
	if (record) return record;
	const resolved = path.resolve(rootSessionFile);
	return resolved !== canonical ? readSelectionRecord(selectionFileForPath(agentDir, resolved, swarmId)) : undefined;
}

/** `confirmed` lists the identities from this pick that members may run; earlier confirmations are kept. */
export function saveSwarmModels(
	agentDir: string | undefined,
	rootSessionFile: string,
	swarmId: string,
	choices: SwarmModelChoices,
	confirmed: readonly string[],
): void {
	const file = selectionFileForPath(agentDir, canonicalSessionFile(rootSessionFile), swarmId);
	const previous = readSwarmModels(agentDir, rootSessionFile, swarmId);
	// Already launched members keep their approved identity when parked and later revived.
	const approved = [...new Set([...(previous?.approved ?? []), ...confirmed])];
	fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
	writeFileAtomicallySync(file, JSON.stringify(recordSchema.assert({ choices, approved })));
}
