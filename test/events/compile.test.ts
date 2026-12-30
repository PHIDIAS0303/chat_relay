import {execFile} from "node:child_process";
import {copyFile, glob, mkdir, mkdtemp, rm, writeFile} from "node:fs/promises";
import {createRequire} from "node:module";
import {dirname, join} from "node:path";
import {promisify} from "node:util";
import {expect, it} from "vitest";

const tsc = join(dirname(createRequire(import.meta.url).resolve("typescript/package.json")), "bin", "tsc");

// A runtime fixture alone cannot detect a closed TypeScript union or an incompatible dashboard build.
it("builds the node and browser projects with just the example file and its registration", async () => {
	await mkdir("dist", {recursive: true});
	const root = await mkdtemp("dist/event-build-");
	try {
		const events = join(root, "lib/events");
		for await (const file of glob(["*.ts", "tsconfig*.json", "{lib,discord,web}/**/*.{ts,tsx,css}"])) {
			const target = join(root, file);
			await mkdir(dirname(target), {recursive: true});
			await copyFile(file, target);
		}
		await copyFile("test/events/labReading.ts", join(events, "labReading.ts"));
		await copyFile("lib/events/definitions.ts", join(events, "standard.ts"));
		await writeFile(join(events, "definitions.ts"), [
			'import {definitions as standard} from "./standard.js";',
			'import {labReading} from "./labReading.js";',
			"export const definitions = [...standard, labReading] as const;",
		].join("\n"));
		const run = promisify(execFile);
		await run(process.execPath, [tsc, "--build"], {cwd: root}).catch(error => {
			throw new Error(error.stdout || error.message, {cause: error});
		});
		const {stdout} = await run(process.execPath, ["--input-type=module", "-e", [
			'import {catalog} from "./dist/node/lib/events/catalog.js";',
			"console.log(catalog.events.LAB_READING.descriptor.sample);",
		].join("\n")], {cwd: root});
		expect(stdout.trim()).toBe("Ada recorded 0 °C");
	} finally {
		await rm(root, {recursive: true, force: true});
	}
}, 30_000);
