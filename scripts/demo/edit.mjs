import assert from "node:assert/strict";
import {join} from "node:path";
import {readJson, saveJson} from "./capture.mjs";

// Times come from the renderer, in milliseconds since the Unix epoch. The bitmap
// scale can differ from both CSS pixels and window.devicePixelRatio on Windows.
export function screenplay({recording, capture}, video, viewport, {cues, input}) {
	const {width, height, duration_ms: duration} = video;
	assert(width === recording.dimensions.width && height === recording.dimensions.height && duration > 0);
	assert(cues.length && cues.filter(c => c.cover).length === 1, "Select one cover cue");
	const ms = at => Math.max(0, Math.round(at - capture.origin_epoch_seconds * 1000));
	const sx = width / viewport.width;
	const sy = height / viewport.height;
	const events = [...recording.events, ...input.map(({at, type, x, y, display}) => ({
		source_ms: ms(at), type, ...(type === "typing" ? {display} : {position: {x: x * sx, y: y * sy}}),
	}))].sort((a, b) => a.source_ms - b.source_ms);
	assert(events.some(event => event.type === "click"), "Missing click evidence");
	const wide = {center: {x: width / 2, y: height / 2}, zoom: 1};
	const camera = [{at_ms: 0, ...wide}];
	const captions = [];
	const highlights = [];
	let cover;
	for (const [i, {at, text, box, zoom, highlight, cover: pick}] of cues.entries()) {
		const start = i ? ms(at) : 0;
		const end = i + 1 < cues.length ? ms(cues[i + 1].at) - 80 : duration;
		assert(end > start && end <= duration, "Cue is outside the recording");
		if (text) { captions.push({start_ms: start, end_ms: end, text}); }
		if (pick) { cover = {at_ms: Math.floor((start + end) / 2)}; }
		if (zoom !== undefined) {
			const last = camera.at(-1);
			assert(start > last.at_ms + 500, "Leave time for the camera to settle");
			camera.push({...last, at_ms: start - 480});
			const center = zoom === 1 ? wide.center : {
				x: (box.x + box.width / 2) * sx, y: (box.y + box.height / 2) * sy,
			};
			camera.push({at_ms: start, center, zoom});
		}
		if (highlight) {
			const x = Math.max(0, (box.x - 4) * sx);
			const y = Math.max(0, (box.y - 4) * sy);
			assert(end - start > 500);
			highlights.push({start_ms: start + 300, end_ms: end - 100, rect: {
				x, y, width: Math.min(width - x, (box.width + 8) * sx),
				height: Math.min(height - y, (box.height + 8) * sy),
			}});
		}
	}
	return {
		version: 1,
		recording: {...recording, path: "raw/recording.webm", events},
		edit: {clips: [{start_ms: 0, end_ms: duration}], cover, camera, captions, highlights,
			style: {accent: "#4a8fff", camera_response_ms: 420, cursor_size: 0.86}},
		render: {width: Math.min(1440, width - width % 2), fps: Math.min(60, Math.round(video.fps))},
	};
}

export async function render(cirro, dir) {
	const raw = join(dir, "raw");
	const video = join(raw, "recording.webm");
	const script = join(dir, "screenplay.json");
	const output = join(dir, "demo.webm");
	await cirro("encode-capture", join(raw, "manifest.json"), "-o", video);
	const inspected = JSON.parse(await cirro("inspect", video, "--json"));
	await saveJson(join(dir, "raw-inspect.json"), inspected);
	const {viewport} = await readJson(join(raw, "manifest.json"));
	const encoded = await readJson(join(raw, "recording.json"));
	const timing = await readJson(join(dir, "timing.json"));
	const plan = screenplay(encoded, inspected, viewport, timing);
	await saveJson(script, plan);
	await saveJson(join(dir, "validation.json"), JSON.parse(await cirro("validate", script, "--json")));
	await saveJson(join(dir, "final-render.json"), JSON.parse(await cirro("render", script, "-o", output, "--json")));
	return plan;
}
