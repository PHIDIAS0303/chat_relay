import { defineConfig } from "vite";
import {readFile} from "node:fs/promises";
import { clusterioPlugin } from "@clusterio/web_ui/vite.mjs";

// Optional, pack-specific presentation data for local dashboard builds only.
const menu = process.env.CHAT_RELAY_EMOJI_LAYOUT;
export default defineConfig({
	define: menu ? {__EMOJI_LAYOUT__: JSON.stringify(JSON.parse(await readFile(menu, "utf8")))} : {},
	plugins: [clusterioPlugin()],
});
