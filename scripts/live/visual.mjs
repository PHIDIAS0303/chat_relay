// Offline comparison of a cropped Discord Web message with the verified attachment.
// Use the same isolated Chromium as the dashboard tests. No account or browser profile.
import assert from "node:assert/strict";
import {readFile, stat} from "node:fs/promises";
import {PNG} from "pngjs";
import {checkImage} from "./probe.mjs";

// Match just opaque artwork so the Discord theme doesn't influence the result.
// Sample a bounded number of pixels and abandon positions above the error threshold.
export function findArtwork({data, width, height}, tile) {
	const points = [];
	const size = tile.width;
	const step = Math.max(2, Math.floor(size / 48));
	// A missing productivity badge can affect too few pixels to fail the whole-image average.
	const regions = Array.from({length: 16}, () => []);
	for (let y = 0; y < size; y += step) {
		for (let x = 0; x < size; x += step) {
			const i = (y * size + x) * 4;
			if (tile.data[i + 3] < 248) { continue; }
			const point = {offset: (y * width + x) * 4, r: tile.data[i], g: tile.data[i + 1], b: tile.data[i + 2]};
			points.push(point);
			regions[Math.floor(4 * y / size) * 4 + Math.floor(4 * x / size)].push(point);
		}
	}
	if (points.length < 40) { return null; }
	// A blank card must not match a solid-colour placeholder.
	const shades = points.map(p => p.r + p.g + p.b);
	if (Math.max(...shades) - Math.min(...shades) < 60) { return null; }
	const difference = (start, point) => {
		const i = start + point.offset;
		return Math.abs(point.r - data[i]) + Math.abs(point.g - data[i + 1]) + Math.abs(point.b - data[i + 2]);
	};
	const intact = start => regions.every(region => region.length < 12
		|| region.reduce((sum, p) => sum + difference(start, p), 0) <= region.length * 3 * 45);
	const channels = points.length * 3;
	// At 1× the actual Discord JPEG averaged 13.8 per channel. A stretched
	// 32px placeholder, missing art and half-clipped icons all exceeded 16.
	let best = 16 * channels;
	let match = null;
	for (let y = 0; y <= height - size; y++) {
		for (let x = 0; x <= width - size; x++) {
			const start = (y * width + x) * 4;
			let sum = 0;
			for (const p of points) {
				sum += difference(start, p);
				if (sum >= best) { break; }
			}
			if (sum < best && intact(start)) {
				best = sum;
				match = {size, error: sum / channels};
			}
		}
	}
	return match;
}

export async function verifyScreenshot(receipt, screenshot) {
	assert((await stat(receipt)).size <= 1024 * 1024 && (await stat(screenshot)).size <= 2 * 1024 * 1024,
		"Use a local receipt and just the cropped message");
	let state;
	try {
		state = JSON.parse(await readFile(receipt, "utf8"));
	} catch {
		throw new Error("Unreadable receipt");
	}
	assert(state?.phase === "complete" && state.message && state.target?.artwork && state.png,
		"Use a completed research receipt");
	const side = state.target.size;
	checkImage(Buffer.from(state.png, "base64"), state.target.artwork, undefined, side);
	// Previous receipts captured the old 80 CSS pixel thumbnail.
	const display = side === undefined ? 80 : Math.min(side, 300);
	const scales = [1, 1.25, 1.5, 2].map(scale => Math.round(display * scale));
	const shot = await readFile(screenshot);
	const jpeg = shot[0] === 255 && shot[1] === 216;
	assert(jpeg || shot.subarray(1, 4).toString() === "PNG", "Provide a PNG or JPEG crop");
	const {chromium} = await import("@playwright/test");
	const browser = await chromium.launch();
	try {
		const page = await browser.newPage({offline: true});
		const rendered = await page.evaluate(async ({crop, png, sizes}) => {
			const draw = async (src, size) => {
				const image = new Image();
				image.src = src;
				await image.decode();
				const canvas = document.createElement("canvas");
				canvas.width = size ?? image.width;
				canvas.height = size ?? image.height;
				if (canvas.width > 2048 || canvas.height > 1024) { throw new Error("Crop to the bot message first"); }
				const context = canvas.getContext("2d");
				context.drawImage(image, 0, 0, canvas.width, canvas.height);
				return canvas.toDataURL().split(",")[1];
			};
			const output = [await draw(crop)];
			for (const size of sizes) {
				output.push(await draw(png, size));
			}
			return output;
		}, {sizes: scales, crop: `data:image/${jpeg ? "jpeg" : "png"};base64,${shot.toString("base64")}`,
			png: `data:image/png;base64,${state.png}`});
		const [screen, ...icons] = rendered.map(data => PNG.sync.read(Buffer.from(data, "base64")));
		const matches = icons.map(tile => findArtwork(screen, tile)).filter(Boolean);
		assert(matches.length, "Cannot match the research image. Check the post, crop and browser zoom.");
		return matches.sort((a, b) => a.error - b.error)[0];
	} finally {
		await browser.close();
	}
}
