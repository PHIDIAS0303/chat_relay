import { defineConfig } from "vitest/config";

// Tests run on the TypeScript source directly, so they need no build first.
// vite.config.js builds the web bundle and is not used here.
export default defineConfig({
	test: {
		include: ["test/**/*.test.ts"],
		setupFiles: ["test/noNetwork.ts"],
		coverage: {
			include: ["*.ts", "lib/**/*.ts", "discord/**/*.ts"],
			reporter: ["text", "html", "json-summary", "lcovonly"],
		},
	},
});
