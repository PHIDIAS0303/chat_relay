// Opt-in Capture adapter. The calling plugin owns the browser, fixture, actions and assertions.
import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {access, readdir, readFile, writeFile} from "node:fs/promises";
import {homedir} from "node:os";
import {join, resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {promisify} from "node:util";

const exec = promisify(execFile);
export const readJson = async file => JSON.parse(await readFile(file, "utf8"));
export const saveJson = (file, data) => writeFile(file, `${JSON.stringify(data, null, 2)}\n`, {flag: "wx"});

async function captureRoot() {
	if (process.env.CAPTURE_ROOT) { return resolve(process.env.CAPTURE_ROOT); }
	const home = process.env.CODEX_HOME || join(homedir(), ".codex");
	const base = join(home, "plugins/cache/openai-curated-remote/capture");
	const versions = (await readdir(base).catch(() => [])).filter(v => /^\d+\.\d+\.\d+$/.test(v));
	assert(versions.length, "Install the Capture plugin or set CAPTURE_ROOT to its version directory");
	return join(base, versions.sort((a, b) => a.localeCompare(b, "en", {numeric: true})).at(-1));
}

export async function captureTools() {
	const skills = join(await captureRoot(), "skills");
	const windows = process.platform === "win32";
	const launcher = join(skills, "cirro-setup/scripts", windows ? "cirro.cmd" : "cirro.sh");
	const helper = join(skills, "create-demo-video/scripts/capture.mjs");
	await Promise.all([access(launcher), access(helper)]);
	async function cirro(...args) {
		const options = {encoding: "utf8", windowsHide: true, maxBuffer: 16 * 1024 * 1024};
		if (!windows) { return (await exec("sh", [launcher, ...args], options)).stdout; }
		// Pass paths as arguments, never interpolate a path into PowerShell source.
		const result = await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
			"$a = ConvertFrom-Json $env:DEMO_ARGS; & $env:DEMO_CIRRO @a; exit $LASTEXITCODE"],
		{...options, env: {...process.env, DEMO_CIRRO: launcher, DEMO_ARGS: JSON.stringify(args)}});
		return result.stdout;
	}
	assert.match(await cirro("--version"), /^cirro \d+/);
	const {startCapture} = await import(pathToFileURL(helper));
	return {cirro, startCapture};
}

// The Capture helper already records trusted pointer input. Keep the same clock for
// wheel events, cues and ordinary synthetic keyboard input. Never store typed text.
function listen() {
	const events = [];
	const clock = event => performance.timeOrigin + event.timeStamp;
	const stop = new AbortController();
	const options = {capture: true, passive: true, signal: stop.signal};
	document.addEventListener("wheel", event => {
		if (event.isTrusted) {
			events.push({at: clock(event), type: "scroll", x: event.clientX, y: event.clientY, deltaY: event.deltaY});
		}
	}, options);
	document.addEventListener("beforeinput", event => {
		if (!event.isTrusted || event.inputType !== "insertText") { return; }
		if (event.target.type === "password" || !event.data) {
			events.push({at: clock(event), type: "typing", display: {mode: "protected"}});
			return;
		}
		const last = events.at(-1);
		if (last?.display?.mode === "count" && clock(event) - last.at < 1000) {
			last.display.characters += event.data.length;
		} else {
			events.push({at: clock(event), type: "typing", display: {mode: "count", characters: event.data.length}});
		}
	}, options);
	return () => { stop.abort(); return events; };
}

export async function record(startCapture, page, dir, title, perform) {
	const cues = [];
	const pause = ms => page.waitForTimeout(ms);
	async function cue(text, {focus, zoom, highlight, cover} = {}) {
		const box = focus && await focus.boundingBox();
		assert(!focus || box, "Missing demo focus target");
		cues.push({at: await page.evaluate(() => performance.timeOrigin + performance.now()), text, box, zoom,
			highlight, cover});
	}
	async function click(locator) {
		await locator.scrollIntoViewIfNeeded();
		const box = await locator.boundingBox();
		assert(box, "Missing demo click target");
		await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, {steps: 10});
		await pause(350);
		await locator.click();
		await pause(260);
	}
	const finish = await page.evaluateHandle(listen);
	const capture = await startCapture(page, join(dir, "raw"));
	let failure;
	let result;
	try {
		await page.mouse.move(12, 12);
		result = await perform({cue, click, pause});
		assert(result, "The demo must verify and describe the observed result");
	} catch (error) {
		failure = error;
		throw error;
	} finally {
		try {
			await capture.stop(title, result || "Incomplete");
			const input = await finish.evaluate(stop => stop());
			await saveJson(join(dir, "timing.json"), {cues, input});
		} catch (error) {
			if (!failure) { throw error; }
			process.stderr.write(`Could not finalize the incomplete capture. ${error.message}\n`);
		}
	}
	return result;
}
