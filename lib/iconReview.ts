import {RESERVED_EMOJI_NAME, type IconReview, type ExternalEmojis} from "./iconMessages.js";
import {EMOJI_NAME, type IconReport, type ReportRow} from "./iconReport.js";

/* These checks are shared by the grid and the CLI. The controller rechecks the actual inventory on write. */

export const keyOf = (row: ReportRow) => `${row.category}:${row.id}`;
export const addable = (row: ReportRow) => !row.conflict && ["new", "changed", "missing"].includes(row.state);
// A changed or unused entry can still hold a slot for its old image.
export const removable = (row: ReportRow) => Boolean(row.removal && row.emojiId && row.emojiName && !row.conflict);

type Entry = ExternalEmojis["emojis"][number];

export function validateName(entries: Entry[] | undefined, editing: Entry | undefined, name: string) {
	if (RESERVED_EMOJI_NAME.test(name)) { return "This name is reserved for Chat Relay icons."; }
	if (!EMOJI_NAME.test(name)) { return "Use 2–32 letters (A–Z, a–z), digits or underscores."; }
	const duplicate = entries?.some(entry => (
		entry.id !== editing?.id && entry.name.toLowerCase() === name.toLowerCase()
	));
	return duplicate ? "That name is already taken." : "";
}

export const UNVERIFIED_SELECTION = "Couldn’t verify the selection. Refresh and try again.";

/** Why a plan cannot be applied to the selected rows, or undefined when it can. */
export function planProblem(
	plan: IconReview, report: IconReport, rows: readonly ReportRow[], serverId: string | undefined, now: number,
): string | undefined {
	if (serverId !== plan.serverId || report.server?.name !== plan.serverName
		|| report.revision !== plan.revision || report.applicationId !== plan.applicationId
		|| report.packId !== plan.packId || plan.rows.length !== rows.length || plan.expires <= now
		|| plan.rows.some((row, i) => row.category !== rows[i].category || row.id !== rows[i].id
			|| row.quality || row.action === "conflict" || row.action === "unavailable")) {
		return UNVERIFIED_SELECTION;
	}
	if (plan.creates > plan.remaining) {
		return `Selection needs ${plan.creates} slots. ${plan.remaining} available. Select fewer icons.`;
	}
	return undefined;
}

/** What a removal request names: one registered emoji whose impact was reviewed. Anything else throws. */
export function removalTarget(applicationId: string, packId: number, row: ReportRow) {
	if (!row.emojiName || !row.emojiId || !row.removal || row.category === "quality" || row.conflict) {
		throw new Error("Invalid removal target");
	}
	return [applicationId, row.emojiId, row.emojiName, packId,
		{category: row.category, id: row.id}, row.removal.fingerprint] as const;
}
