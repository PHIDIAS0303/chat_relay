import {readFile} from "node:fs/promises";
import {parse} from "@clusterio/lib";
import type {Achievement} from "../index.js";

type DataPath = (...parts: string[]) => string;

// Use the host's own installation. A headless install may lack graphics or locale files.
async function readCatalog(dataPath: DataPath) {
	const catalog = new Map<string, {mod: string, title: string, description?: string}>();
	for (const mod of ["base", "space-age", "quality", "elevated-rails"]) {
		try {
			const locale = parse(await readFile(dataPath(mod, "locale", "en", `${mod}.cfg`), "utf8"));
			const names = locale["achievement-name"];
			const descriptions = locale["achievement-description"];
			if (typeof names !== "object") { continue; }
			for (const [id, title] of Object.entries(names)) {
				const description = typeof descriptions === "object" ? descriptions[id] : undefined;
				catalog.set(id, {mod, title, description});
			}
		} catch {
			// Optional expansion or missing translations. Fall back to the prototype name.
		}
	}
	return catalog;
}

export function achievementLookup(dataPath: DataPath) {
	let catalog: ReturnType<typeof readCatalog> | undefined;
	return async (id: string): Promise<Achievement> => {
		catalog ??= readCatalog(dataPath);
		const entry = (await catalog).get(id);
		const fallback = id.replace(/[-_]+/g, " ").trim().replace(/^./, first => first.toUpperCase());
		const title = entry?.title || fallback || "Achievement";
		const card: Achievement = {title: title.slice(0, 200)};
		if (entry?.description && !entry.description.includes("__")) {
			card.description = entry.description.slice(0, 1000);
		}
		// Only known built-in prototypes can select a file, never an arbitrary IPC path.
		if (entry && /^[a-z0-9-]+$/.test(id)) {
			try {
				const png = await readFile(dataPath(entry.mod, "graphics", "achievement", `${id}.png`));
				if (png.length <= 96 * 1024 && png.subarray(0, 8).toString("hex") === "89504e470d0a1a0a") {
					card.icon = png.toString("base64");
				}
			} catch {
				// The card also works without a thumbnail.
			}
		}
		return card;
	};
}
