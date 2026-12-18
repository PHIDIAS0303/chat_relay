import {readFile} from "node:fs/promises";
import {join} from "node:path";
import {parse, timeout} from "@clusterio/lib";
import type {Achievement} from "../index.js";
import {SAMPLE_ACHIEVEMENT_ID} from "./iconPack.js";

type DataPath = (...parts: string[]) => string;

async function readIcon(mod: string, id: string, dataPath?: DataPath) {
	const parts = [mod, "graphics", "achievement", `${id}.png`];
	const client = process.env.CHAT_RELAY_FACTORIO_DATA || "/opt/factorio-client/data";
	const paths = new Set([dataPath?.(...parts), join(client, ...parts)]);
	for (const path of paths) {
		if (!path) { continue; }
		try {
			const png = await readFile(path);
			if (png.length <= 96 * 1024 && png.subarray(0, 8).toString("hex") === "89504e470d0a1a0a") {
				return png.toString("base64");
			}
		} catch {
			// Graphics are optional on headless installs.
		}
	}
	return undefined;
}

export function previewIcon(dataPath?: DataPath) {
	return readIcon("base", SAMPLE_ACHIEVEMENT_ID, dataPath);
}

/** Share the fixed thumbnail between previews and test deliveries. Retry misses as hosts come online. */
export function previewIconLookup(hosts: () => Iterable<number>, request: (id: number) => Promise<{icon?: string}>) {
	async function load(ids: number[]) {
		const local = await previewIcon();
		if (local) { return local; }
		const sources = ids.map(async id => {
			const {icon} = await request(id);
			if (!icon?.startsWith("iVBORw0KGgo") || icon.length > 131072) { throw new Error("No icon"); }
			return icon;
		});
		return timeout(Promise.any(sources).catch(() => undefined), 1500, undefined);
	}
	let pending: ReturnType<typeof load> | undefined;
	let sources = "";
	let expires = 0;
	return () => {
		const ids = [...hosts()].sort((a, b) => a - b);
		const key = ids.join(",");
		if (!pending || key !== sources || Date.now() >= expires) {
			sources = key;
			expires = Date.now() + 60_000;
			pending = load(ids);
		}
		return pending;
	};
}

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
			const icon = await readIcon(entry.mod, id, dataPath);
			if (icon) { card.icon = icon; }
		}
		return card;
	};
}
