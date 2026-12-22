/** @jsxImportSource @oh-my-pi/pi-tui */
/**
 * The swarm board: a read-only view of one board that reads its source again
 * on every notification and unsubscribes when it unmounts.
 *
 * The terminal draws the full-screen board (`styles/panels/swarm-board.ts`)
 * from {@link SwarmPanesModel}: Overview, Roster, Posts and Message panes.
 * Tern receives a card from {@link SwarmBoardModel}: a Board, Members and
 * Overview tab strip, the keyed feed (each row's text and action buttons) and
 * the footer buttons. In both, a `#seq` citation of a post the board has
 * selects that post, and any other action goes to the host.
 */
import { type JSXNode, type KeyEvent, nativeRendering, onCleanup, untrack } from "@oh-my-pi/pi-tui";
import type { SwarmBoardState, SwarmBoardTab } from "../../../modes/view-model/overlays/swarm-board-types";
import type { NarratorAction } from "../../../modes/view-model/overlays/swarm-view-model";
import "../../styles/panels/swarm-board";
import { SWARM_BOARD_ROLE } from "../../styles/panels/swarm-board";
import { ActionButton, Hints } from "./common";
import { navigateAct, SWARM_TAB_LABELS, SWARM_TABS, SwarmBoardModel } from "./swarm-board-model";
import { SwarmPanesModel, type SwarmPanesView } from "./swarm-panes";

export interface SwarmBoardProps {
	readonly getState: () => SwarmBoardState;
	/** Returns the unsubscribe; the component unsubscribes when it unmounts. */
	readonly subscribe: (listener: () => void) => () => void;
	readonly refresh: () => void;
	readonly onClose: () => void;
	readonly onNavigate: (action: NarratorAction) => void;
	readonly onCustomPage?: () => void;
	readonly initialTab?: SwarmBoardTab;
	readonly since?: number;
	/** The terminal board's selection, filter, focus and zoom to open with, in place of `initialTab` and `since`. */
	readonly view?: SwarmPanesView;
	/** Terminal rows (`shell.size().rows`). */
	readonly rows: () => number;
	readonly ref?: (handle: SwarmBoardHandle) => void;
}

export interface SwarmBoardHandle {
	readonly tab: () => SwarmBoardTab;
	/** The terminal board's selection, filter, focus and zoom, to reopen it as it was. */
	readonly view: () => SwarmPanesView;
	showTab(tab: SwarmBoardTab, seq?: number): void;
	showSince(tab: SwarmBoardTab, since: number): void;
	/** Keys offered on the layer (the controller mounts with `{ onKey: key => handle.onKey(key) }`). */
	onKey(key: KeyEvent): boolean;
}

const TAB_ITEMS = SWARM_TABS.map(tab => ({ id: tab, label: SWARM_TAB_LABELS[tab] }));
const NAV_HINTS = [
	{ keys: ["tab"], label: "View" },
	{ keys: ["up", "down"], label: "Move" },
] as const;

function Feed(props: { readonly model: SwarmBoardModel }): JSXNode {
	const { model } = props;
	return (
		<list
			key="feed"
			selected={model.selectedKey ?? null}
			actions={{ click: "select", dblclick: "activate" }}
			grow={1}
			onSelect={item => void model.selectKey(item)}
			onActivate={item => model.activateKey(item)}
		>
			{model.rows.map(row => (
				<item key={row.key} label={row.title} value={row.meta} tone={row.tone}>
					{row.text && <text key="text" text={row.text} wrap="word" />}
					{row.actions?.length && (
						<row key="actions" gap="sm" wrap>
							{row.actions.map(action => {
								const act = navigateAct(row.key, action);
								return <ActionButton id={act} nodeKey={act} label={action.label} />;
							})}
						</row>
					)}
				</item>
			))}
		</list>
	);
}

export function SwarmBoard(props: SwarmBoardProps): JSXNode {
	const model = new SwarmBoardModel(props);
	const panes = new SwarmPanesModel(props, props.view);
	const active = (): SwarmBoardModel | SwarmPanesModel => (untrack(nativeRendering) ? model : panes);
	const unsubscribe = props.subscribe(() => {
		model.reload();
		panes.reload();
	});
	onCleanup(() => {
		model.dispose();
		panes.dispose();
		unsubscribe();
	});
	props.ref?.({
		tab: () => active().tab,
		view: () => panes.view(),
		showTab: (tab, seq) => active().showTab(tab, seq),
		showSince: (tab, since) => active().showSince(tab, since),
		onKey: key => active().onKey(key),
	});
	return () => {
		if (!nativeRendering())
			return (
				<col
					key="swarm"
					role={SWARM_BOARD_ROLE}
					term={() => ({ model: panes, rev: panes.rev(), now: panes.now() })}
					grow={1}
				/>
			);
		model.rev();
		return untrack(() => (
			<col key="swarm" grow={1} onAction={act => model.onAction(act)}>
				<card key="sheet" role="omp.overlay.swarm" head={`${model.title} · #${model.state.head}`} grow={1}>
					<tabs key="tabs" items={TAB_ITEMS} active={model.tab} onSelect={item => model.onTabSelect(item)} />
					<Feed model={model} />
					<row key="footer" gap="md" wrap align="center">
						<Hints hints={NAV_HINTS} />
						{model.customPageAvailable() && <ActionButton id="custom-page" label="Custom page" keys={["o"]} />}
						<ActionButton id="refresh" label="Refresh" keys={["r"]} />
						<ActionButton id="close" label="Close" keys={["escape"]} />
					</row>
				</card>
			</col>
		));
	};
}
