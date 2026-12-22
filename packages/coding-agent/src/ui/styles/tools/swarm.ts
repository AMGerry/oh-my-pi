/**
 * `swarm`: the board tools' card. Folded, one line says what the call did:
 *
 * ```
 * ● Swarm(Spawned worker @parser)
 * ● Swarm(Read swarm status (board #23)) (ctrl+o to expand)
 * ```
 *
 * with the reason on a second line when the call failed. The dot is green once
 * done, yellow while the call runs and red when it failed, and the expand hint
 * shows where the body tells more than the line. Expanded, the head's facts and
 * the word-wrapped body rows follow the line in full.
 *
 * The look is not animated, so the transcript never ticks a parked wait.
 *
 * Reads: `meta`, `note`, `status`, `tone`, `collapsed`, `term.swarm`
 * ({@link SwarmTerm}).
 */
import type { UiNode } from "@oh-my-pi/pi-tui";
import type { Block, PaintContext } from "@oh-my-pi/pi-tui/term/paint";
import { styledText } from "@oh-my-pi/pi-tui/term/painters/layout";
import { flattenLine } from "@oh-my-pi/pi-tui/text/sanitize";
import { truncate, visibleWidth, wrap } from "@oh-my-pi/pi-tui/text/width";
import type { Theme } from "@oh-my-pi/pi-tui/theme/contract";
import { expandKeyLabel } from "../../keys/hints";
import type { SwarmCardStatus, SwarmTerm } from "../../tools/swarm";
import { defineToolLook, isExpanded, toolProps } from "./look";

/** What a board card draws (plain strings; the card styles them). */
export interface SwarmCardRows extends SwarmTerm {
	readonly status: SwarmCardStatus;
	/** Facts an expanded card adds under its line. */
	readonly facts?: string;
	readonly expanded: boolean;
}

const STATUS_COLORS = { running: "warning", done: "success", error: "error", cancelled: "muted" } as const;

/** `● Swarm(<summary>)`, cut to `width` with the closing bracket and the hint kept. */
function headLine(theme: Theme, width: number, card: SwarmCardRows): string {
	const dot = theme.fg(STATUS_COLORS[card.status], theme.symbols.preset === "ascii" ? "*" : "●");
	const lead = `${dot} ${theme.style("strong", theme.fg("warning", "Swarm"))}${theme.fg("text", "(")}`;
	const close = theme.fg("text", ")");
	const hint = card.more && !card.expanded ? theme.fg("dim", ` (${expandKeyLabel(theme)} to expand)`) : "";
	const bare = width - visibleWidth(lead) - 1;
	const room = bare - visibleWidth(hint);
	const fits = room >= Math.min(visibleWidth(card.summary), 24);
	const summary = theme.fg("text", truncate(card.summary, Math.max(1, fits ? room : bare)));
	return truncate(`${lead}${summary}${close}${fits ? hint : ""}`, width);
}

/** A board card's rows at `width`: its line, then the reason of a failure, or everything once expanded. */
export function swarmCardRows(theme: Theme, width: number, card: SwarmCardRows): string[] {
	const columns = Math.max(1, width);
	const inner = Math.max(1, columns - 2);
	const color = card.error ? "error" : "dim";
	const reason = card.error ? flattenLine(card.rows.join(" ")) : "";
	const head = headLine(theme, columns, { ...card, more: card.error ? visibleWidth(reason) > inner : card.more });
	if (!card.expanded) {
		return reason ? [head, truncate(`  ${theme.fg(color, truncate(reason, inner))}`, columns)] : [head];
	}
	const facts = card.facts ? wrap(theme.fg("muted", card.facts), inner) : [];
	const body = card.rows.flatMap(row => row.split("\n").flatMap(line => wrap(theme.fg(color, line), inner)));
	return [head, ...[...facts, ...body].map(row => truncate(`  ${row}`, columns))];
}

function paintSwarm(node: UiNode, cx: PaintContext): Block {
	const { theme, width } = cx;
	const props = toolProps(node);
	const term = props.term?.swarm as SwarmTerm | undefined;
	const status: SwarmCardStatus =
		props.tone === "error" || props.status === "error"
			? "error"
			: props.status === "done" || props.status === "cancelled"
				? props.status
				: "running";
	const facts = [...(props.meta ?? []), ...(props.note ? [props.note] : [])].map(part => styledText(theme, part));
	return {
		rows: swarmCardRows(theme, width, {
			summary: term?.summary ?? styledText(theme, props.title),
			more: term?.more === true,
			rows: term?.rows ?? [],
			error: term?.error === true,
			status,
			facts: facts.join(theme.symbols.symbol("sep.dot")),
			expanded: isExpanded(props),
		}),
	};
}

defineToolLook("swarm", { paint: paintSwarm });
