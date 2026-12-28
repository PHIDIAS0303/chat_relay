import { defineConfig } from "vite";
import { clusterioPlugin } from "@clusterio/web_ui/vite.mjs";
import { codecovVitePlugin } from "@codecov/vite-plugin";

export default defineConfig({
	plugins: [
		clusterioPlugin(),
		codecovVitePlugin({
			enableBundleAnalysis: process.env.CODECOV_TOKEN !== undefined,
			bundleName: "chat_relay",
			uploadToken: process.env.CODECOV_TOKEN,
		})
	],
});
