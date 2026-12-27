// Also run inside the controller container. Return only a comparison and the identity of
// the file that was read. Clusterio saves by replacing the file, never by editing in place.
import {open} from "node:fs/promises";

export async function persistedPrefix(path) {
	const file = await open(path, "r");
	try {
		const {ino, mtimeNs} = await file.stat({bigint: true});
		const config = JSON.parse(await file.readFile("utf8"));
		return {original: config["chat_relay.in_game_prefix"] === "[discord]", revision: `${ino}:${mtimeNs}`};
	} finally {
		await file.close();
	}
}

if (import.meta.main) {
	const result = await persistedPrefix("/clusterio/data/config-controller.json");
	process.stdout.write(JSON.stringify(result));
}
