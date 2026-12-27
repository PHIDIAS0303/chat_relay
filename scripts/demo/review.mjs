import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile, writeFile} from "node:fs/promises";
import {join} from "node:path";
import {saveJson} from "./capture.mjs";

export const digest = data => createHash("sha256").update(data).digest("hex");

export function evidence({title, result, revision}, bytes) {
	assert.match(revision, /^[a-f0-9]{40}$/);
	assert(title && result && bytes.length && bytes.readUInt32BE() === 0x1A45DFA3, "Missing WebM or demo result");
	return {title, result, revision, bytes: bytes.length, sha256: digest(bytes)};
}

async function decode({base64, times}) {
	const video = document.createElement("video");
	video.muted = true;
	document.body.append(video);
	const failed = new Promise((resolve, reject) => {
		video.onerror = () => reject(new Error("Chromium could not decode the demo"));
		AbortSignal.timeout(30000).onabort = () => reject(new Error("Timed out checking demo playback"));
	});
	const ready = new Promise(resolve => { video.onloadeddata = resolve; });
	video.src = `data:video/webm;base64,${base64}`;
	await Promise.race([ready, failed]);
	const canvas = document.createElement("canvas");
	canvas.width = 128;
	canvas.height = 96;
	const ctx = canvas.getContext("2d", {willReadFrequently: true});
	const frames = [];
	for (const time of times) {
		const sought = new Promise(resolve => { video.onseeked = resolve; });
		video.currentTime = time / 1000;
		await Promise.race([sought, failed]);
		ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
		const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
		let low = 255;
		let high = 0;
		for (let i = 0; i < pixels.length; i += 4) {
			low = Math.min(low, pixels[i + 1]);
			high = Math.max(high, pixels[i + 1]);
		}
		if (high - low < 24) { throw new Error(`Blank frame near ${time} ms`); }
		frames.push(canvas.toDataURL());
	}
	const {duration, videoWidth: width, videoHeight: height} = video;
	return {duration, width, height, distinct: new Set(frames).size};
}

export async function verifyVideo(browser, bytes, plan) {
	const page = await browser.newPage({serviceWorkers: "block"});
	const duration = plan.edit.clips[0].end_ms;
	const times = [100, ...plan.edit.captions.map(c => Math.round((c.start_ms + c.end_ms) / 2)), duration - 150];
	try {
		await page.route("**/*", route => route.abort());
		const decoded = await page.evaluate(decode, {base64: bytes.toString("base64"), times});
		assert(decoded.distinct >= 3, "The demo looks frozen");
		assert(Math.abs(decoded.duration * 1000 - duration) < 200, "Incomplete playback");
		assert.equal(decoded.width, plan.render.width);
		return {...decoded, times};
	} finally {
		await page.close();
	}
}

const escape = value => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export async function review(browser, dir, story, plan) {
	const bytes = await readFile(join(dir, "demo.webm"));
	const meta = evidence(story, bytes);
	const checked = await verifyVideo(browser, bytes, plan);
	await saveJson(join(dir, "playback.json"), checked);
	const html = `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy"
content="default-src 'none'; media-src 'self' file:; style-src 'unsafe-inline'">
<title>${escape(meta.title)} · Local review</title>
<style>
body{margin:24px auto;padding:0 20px;background:#0d1117;color:#e6edf3;font:16px/1.5 system-ui;max-width:1050px}
header,footer{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
h1{font-size:24px;margin:0}a{color:#8ec5ff}video{display:block;background:black;max-height:71vh;width:100%}
small,footer{color:#a3b1c4;overflow-wrap:anywhere}footer{margin-top:10px;font-size:14px}
</style><header><h1>${escape(meta.title)}</h1><small>Local review · ${meta.revision.slice(0, 10)}</small></header>
<p>${escape(meta.result)}</p>
<video src="demo.webm" controls playsinline preload="metadata"></video>
<footer><span>${checked.width} × ${checked.height} · ${checked.duration.toFixed(1)} s ·
${checked.times.length} frames checked</span>
<a href="demo.webm">Open video</a></footer>
<small>SHA-256 ${meta.sha256}</small></html>`;
	await writeFile(join(dir, "review.html"), html, {flag: "wx"});
	await saveJson(join(dir, "evidence.json"), meta);
}
