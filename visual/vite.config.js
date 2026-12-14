import {fileURLToPath} from "node:url";
import {defineConfig} from "vite";

const here = file => fileURLToPath(new URL(file, import.meta.url));

// Production React and the real dashboard, isolated from the local controller and .env.local.
export default defineConfig({
	root: here("./"),
	envDir: false,
	resolve: {alias: {
		"@clusterio/lib": here("./config.js"),
		"@clusterio/web_ui": here("./cluster.jsx"),
	}},
	build: {
		outDir: here("../dist/visual"),
		emptyOutDir: true,
		chunkSizeWarningLimit: 1000,
		rolldownOptions: {
			onwarn(warning, warn) {
				// Ant Design's "use client" directives are redundant in a browser-only bundle.
				if (warning.code !== "MODULE_LEVEL_DIRECTIVE") { warn(warning); }
			},
		},
	},
});
