/**
 * The swarm's queen bee as pixel art: two pixels per cell, drawn with upper
 * half blocks in the sprite's own colors.
 */
import { bgSgr, type ColorDepth, fgSgr } from "@oh-my-pi/pi-tui/theme/color";

const PALETTE: Readonly<Record<string, string>> = {
	c: "#ffd75e", // crown
	r: "#ef5d7e", // crown jewels
	o: "#b4562c", // outline
	y: "#f4bf45", // fur
	l: "#ffe08a", // lit fur
	k: "#33211c", // stripes and eye
	h: "#ffffff", // eye glint
	p: "#f58f7c", // cheek
	w: "#a9c1e3", // wing
	W: "#d7e4f7", // lit wing
	s: "#7a4a33", // sting and feet
};

const SPRITE: readonly string[] = [
	"...c..c..c......",
	"...cr.c.rc.WWw..",
	"...cccccccWWww..",
	"..ooyyyyoWWwww..",
	".oylllyyykWwwkk.",
	"oylllyyyykkywkyo",
	"oylkhyyyykkyykyos",
	"oyykkyyyykkyykyos",
	"oppyyyyyykkyykyo",
	".oyyykyyykkyyko.",
	"..ooyyyyokkook..",
	"...s.oos..s.s...",
];

/** Cells the bee takes across. */
export const BEE_WIDTH = Math.max(...SPRITE.map(row => row.length));
/** Rows the bee takes. */
export const BEE_ROWS = SPRITE.length / 2;

const rowsByDepth = new Map<ColorDepth, readonly string[]>();

/** The bee's rows, each {@link BEE_WIDTH} cells wide. */
export function beeRows(depth: ColorDepth): readonly string[] {
	const cached = rowsByDepth.get(depth);
	if (cached) return cached;
	const rows: string[] = [];
	for (let line = 0; line < SPRITE.length; line += 2) {
		let row = "";
		for (let col = 0; col < BEE_WIDTH; col++) {
			const top = PALETTE[SPRITE[line]![col] ?? "."];
			const bottom = PALETTE[SPRITE[line + 1]![col] ?? "."];
			if (top && bottom) row += `${fgSgr(top, depth)}${bgSgr(bottom, depth)}▀\x1b[39;49m`;
			else if (top) row += `${fgSgr(top, depth)}▀\x1b[39m`;
			else if (bottom) row += `${fgSgr(bottom, depth)}▄\x1b[39m`;
			else row += " ";
		}
		rows.push(row);
	}
	rowsByDepth.set(depth, rows);
	return rows;
}
