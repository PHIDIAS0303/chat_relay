import {hash} from "node:crypto";
import type {Ctl} from "@clusterio/ctl";
import {ClientError, CommandError, TimeoutError, type CommandDefinition} from "@clusterio/lib";
import {isDiscordId} from "../channels.js";

export type Builder = Parameters<NonNullable<CommandDefinition[2]>>[0];

export function discordId(id: string, label: string) {
	if (typeof id !== "string" || !isDiscordId(id)) { throw new CommandError(`Expected a Discord ${label} ID`); }
	return id;
}

export function applyOption(y: Builder) {
	y.option("apply", {type: "string", nargs: 1, describe: "Apply the change using the review from the preview"});
}

/** Show nested grants and linked objects in full even in human output. */
export function show(ctl: Ctl, value: object) {
	ctl.output.result(value, () => { process.stdout.write(`${JSON.stringify(value, null, 2)}\n`); });
}

/**
 * Compare the requested edit with the preview on the same controller. Never hash the credentials.
 * The controller still authorizes the caller and checks the expected values when it performs the write.
 */
export function reviewed(ctl: Ctl, apply: string | undefined, change: object) {
	const review = hash("sha256", JSON.stringify([ctl.config.get("ctl.controller_url"), change]));
	if (apply === undefined) {
		show(ctl, {...change, applied: false, review});
		return false;
	}
	if (apply !== review) {
		throw new CommandError("The target, edit or saved value changed. Preview the change again without --apply.");
	}
	return true;
}

/** A lost reply can mean that the edit succeeded. Never repeat the request on the caller's behalf. */
export async function writeOnce<T>(check: string, write: () => Promise<T>): Promise<T> {
	try {
		return await write();
	} catch (error) {
		if (error instanceof ClientError && !(error instanceof TimeoutError)) { throw error; }
		throw new CommandError(`Could not confirm the change. ${check} before trying again.`);
	}
}
