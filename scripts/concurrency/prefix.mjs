import {randomBytes} from "node:crypto";
import {withReceipt} from "../live/receipts.mjs";
import {original} from "./settings.mjs";

// Only these fixed messages are safe to show in the live command.
export class PrefixCheckError extends Error {}

function requireCheck(condition, message) {
	if (!condition) { throw new PrefixCheckError(message); }
}

// Restrict the optional localhost check to the standard prefix. Never journal configuration or credentials.
export function liveMode(args, env) {
	requireCheck(!env.CI && !env.GITHUB_ACTIONS && !env.PWDEBUG && !env.DEBUG && !env.NODE_DEBUG,
		"Live browser tests require a local session outside CI without debug logging.");
	requireCheck(args.length === 1 && ["--live", "--recover"].includes(args[0]),
		"Choose --live for a temporary localhost prefix change or --recover for an interrupted check.");
	return args[0];
}

// If the probe itself fails, immediate recovery must still reject the original, unchanged file.
async function rememberRevision(state, record, persisted) {
	let revision = state.restoring ?? state.initial;
	try {
		revision = (await persisted()).revision;
	} finally {
		record({restoring: revision});
	}
}

export async function checkPrefix(directory, mode, {digest, read, restore, exercise, persisted, waitForSave}) {
	requireCheck(mode === "--live" || mode === "--recover", "Choose --live or --recover.");
	requireCheck(typeof digest === "string" && /^[a-f0-9]{64}$/.test(digest), "Could not identify the build.");
	const recover = mode === "--recover";
	return withReceipt(directory, "settings", recover, async (state, record) => {
		if (!recover) {
			requireCheck(await read() === original, "The prefix must start at its default. No changes made.");
			const disk = await persisted();
			requireCheck(disk.original, "The prefix on disk must also be the default. No changes made.");
			record({target: {run: randomBytes(6).toString("hex"), digest}, initial: disk.revision});
		}
		const {target} = state;
		requireCheck(target?.digest === digest && typeof target.run === "string" && /^[a-f0-9]{12}$/.test(target.run),
			"Check the controller and receipt. The build differs or the record is invalid.");
		const first = `[A${target.run.slice(0, 7)}]`;
		const second = `[B${target.run.slice(0, 7)}]`;
		try {
			if (!recover) { await exercise(first, second); }
		} finally {
			const current = await read();
			if (current !== original) {
				requireCheck(current === first || current === second, "Another prefix is in use. Cleanup stopped.");
				// An in-flight autosave can still replace the old default file with a test value.
				// Carry the file identity across recovery. Always try the guarded restore even if the probe fails.
				try {
					await rememberRevision(state, record, persisted);
				} finally {
					await restore(current);
				}
			}
			for (let attempt = 0; ; attempt++) {
				const disk = await persisted();
				requireCheck(await read() === original, "Could not verify the original prefix. Inspect settings.");
				if (disk.original && disk.revision !== state.restoring) { break; }
				requireCheck(attempt < 30, "Prefix unverified on disk. Check autosave and run --recover.");
				await waitForSave(attempt);
			}
		}
	});
}
