import {defineConfig} from "@playwright/test";

const baseURL = "http://dashboard.test";
export default defineConfig({
	testDir: ".",
	outputDir: "../dist/visual-results",
	workers: 1,
	reporter: "list",
	expect: {toHaveScreenshot: {animations: "disabled", maxDiffPixelRatio: 0.001}},
	use: {baseURL, locale: "en-US", timezoneId: "America/New_York", colorScheme: "dark"},
});
