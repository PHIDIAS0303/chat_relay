import {RemoveAppIconRequest, RemoveServerIconRequest, type IconReview} from "../index.js";
import type {IconReport, ReportRow} from "./iconReport.js";

/* What the Emojis tab checks between the inventory it shows and what it asks the controller to change. */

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

/** The removal of one emoji from the destination of the report. A server is never left out. */
export function removalRequest(
	{applicationId, packId, server}: {applicationId: string; packId: number; server: IconReport["server"]},
	row: ReportRow,
) {
	if (!row.emojiName || !row.emojiId || !row.removal || row.category === "quality" || row.conflict
		|| row.state !== "unchanged") { throw new Error("Invalid removal target"); }
	const args = [applicationId, row.emojiId, row.emojiName, packId,
		{category: row.category, id: row.id}, row.removal.fingerprint] as const;
	return server ? new RemoveServerIconRequest(...args, server.id, server.name) : new RemoveAppIconRequest(...args);
}
