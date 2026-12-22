/**
 * Terminal look of the swarm tray (`col` `omp.hud.swarm`), one row each:
 *
 * ```
 * > ● Swarm(Title)  author: latest post · 23 posts · alt+s board · alt+x dismiss
 *   ● Agent(role: name)  activity · 6m38s
 *   ↓ 9 more
 * ```
 *
 * The dot is yellow while its row works, hollow while the swarm is idle and
 * green once it is done. What a row is about gives way first: the latest post
 * and the activity are cut so the counts, keys and clock stay whole. Clicks
 * send `swarm.open=<row>`.
 */
import type { UiNode } from "@oh-my-pi/pi-tui";
import { type Block, defineRolePainter, EMPTY_BLOCK, type Hit, type PaintContext } from "@oh-my-pi/pi-tui/term/paint";
import { flattenLine, stripControl } from "@oh-my-pi/pi-tui/text/sanitize";
import { truncate, visibleWidth } from "@oh-my-pi/pi-tui/text/width";
import type { Theme } from "@oh-my-pi/pi-tui/theme/contract";
import { formatCount, formatDuration } from "@oh-my-pi/pi-utils";
import { type SwarmTrayMember, type SwarmTrayModel, type SwarmTraySwarm, TRAY_MEMBERS } from "../../dock/swarm-tray";
import { keyLabel } from "../../keys/hints";
import { termOf } from "../messages/fill";

/** Narrowest middle text worth showing. */
const MIN_TEXT = 8;
/** Characters of a post the row reads. */
const TEXT_CHARS = 1_000;

const clean = (text: string): string => flattenLine(stripControl(text.slice(0, TEXT_CHARS)));

/** `head  text · tail`, the text cut to what is left; without room it goes, then the tail. */
function row(theme: Theme, width: number, head: string, text: string, tail: readonly string[]): string {
	const dot = theme.fg("dim", " · ");
	for (let kept = tail.length; kept >= 0; kept--) {
		const end = tail
			.slice(0, kept)
			.map(part => `${dot}${part}`)
			.join("");
		const room = width - visibleWidth(head) - visibleWidth(end) - 2;
		if (text && room >= Math.min(MIN_TEXT, visibleWidth(text)))
			return `${head}  ${theme.fg("muted", truncate(text, room))}${end}`;
		if (visibleWidth(head) + visibleWidth(end) <= width) return `${head}${end}`;
	}
	return truncate(head, width);
}

function lead(theme: Theme, selected: boolean, state: "working" | "idle" | "done"): string {
	const plain = theme.symbols.preset === "ascii";
	const cursor = selected ? theme.style("strong", theme.fg("accent", ">")) : " ";
	const dot =
		state === "idle"
			? theme.fg("muted", plain ? "o" : "○")
			: theme.fg(state === "done" ? "success" : "warning", plain ? "*" : "●");
	return `${cursor} ${dot} `;
}

function swarmRow(theme: Theme, width: number, model: SwarmTrayModel, swarm: SwarmTraySwarm): string {
	const selected = model.selected() === 0;
	const name = theme.style("strong", theme.fg("text", `Swarm(${clean(swarm.title)})`));
	const key = (id: string | undefined, label: string): string[] =>
		id ? [`${theme.fg("accent", keyLabel(theme, id))} ${theme.fg("muted", label)}`] : [];
	const tail = [
		...(swarm.failed ? [theme.fg("error", `${swarm.failed} failed`)] : []),
		theme.fg("muted", formatCount("post", swarm.posts)),
		...key(model.boardKey(), "board"),
		...key(model.dismissKey(), "dismiss"),
	];
	const text =
		swarm.state === "done" ? "Done" : swarm.latest ? `${clean(swarm.latest.agent)}: ${clean(swarm.latest.text)}` : "";
	return row(theme, width, `${lead(theme, selected, swarm.state)}${name}`, text, tail);
}

function memberRow(theme: Theme, width: number, member: SwarmTrayMember, selected: boolean, now: number): string {
	const name = theme.fg("text", `Agent(${clean(member.role)}: ${clean(member.name)})`);
	const elapsed = member.startedAt === undefined ? undefined : Math.floor(Math.max(0, now - member.startedAt) / 1000);
	const clock = elapsed === undefined ? "" : elapsed < 60 ? `${elapsed}s` : formatDuration(elapsed * 1000);
	return row(
		theme,
		width,
		`${lead(theme, selected, "working")}${name}`,
		member.activity ? clean(member.activity) : "",
		clock ? [theme.fg("dim", clock)] : [],
	);
}

function paintTray(node: UiNode, cx: PaintContext): Block {
	const { tray: model, now } = termOf<{ tray: SwarmTrayModel; now: number }>(node);
	const swarm = model?.swarm();
	if (!model || !swarm) return EMPTY_BLOCK;
	const { theme, width } = cx;
	const members = model.members();
	const offset = model.offset();
	const shown = members.slice(offset, offset + TRAY_MEMBERS);
	const rows = [swarmRow(theme, width, model, swarm)];
	for (const [index, member] of shown.entries())
		rows.push(memberRow(theme, width, member, model.selected() === offset + index + 1, now ?? Date.now()));
	const hits: Hit[] = rows.map((_, index) => ({
		row: index,
		col: 0,
		width,
		height: 1,
		node,
		act: `swarm.open=${index === 0 ? 0 : offset + index}`,
	}));
	const below = members.length - offset - shown.length;
	const plain = theme.symbols.preset === "ascii";
	const more = [
		...(offset ? [`${plain ? "^" : "↑"} ${offset} more`] : []),
		...(below ? [`${plain ? "v" : "↓"} ${below} more`] : []),
	];
	if (more.length) rows.push(truncate(`  ${theme.fg("dim", more.join("  "))}`, width));
	return { rows, hits };
}

defineRolePainter("col", "omp.hud.swarm", paintTray);
