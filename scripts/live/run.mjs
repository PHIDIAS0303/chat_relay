// Local operator entry point. No UI session, bot token or unredacted control data leaves its owner.
import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {readFile} from "node:fs/promises";
import {homedir} from "node:os";
import {join} from "node:path";
import {setTimeout as wait} from "node:timers/promises";
import {control, controller, execute, inspectController, verify} from "../local.mjs";
import {CARD_ACCESS, cleanup, exercise, preflight, restored} from "./operations.mjs";
import {withReceipt} from "./receipts.mjs";

const usage = "Use --check or --live with the CRE channel link, instance ID, pack ID and item name. " +
	"Use --check-research or --live-research without the item name to test only the research post. " +
	"Use --recover with just the same CRE channel link or --visual with a completed receipt and message crop.";
const snowflake = /^\d{17,20}$/;
const prototype = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/;
const number = value => /^-?(0|[1-9]\d*)$/.test(value) && Number.isSafeInteger(Number(value));

export function options(args, env) {
	assert(!env.CI && !env.GITHUB_ACTIONS, "Live Discord tools cannot run in CI");
	const [mode] = args;
	if (mode === "--visual") {
		const [, receipt, screenshot] = args;
		assert(args.length === 3 && receipt && screenshot, usage);
		return {mode, receipt, screenshot};
	}
	const [, link, instance, pack, item] = args;
	const match = /^https:\/\/discord\.com\/channels\/(\d{17,20})\/(\d{17,20})$/.exec(link);
	assert(match && ["--live", "--check", "--live-research", "--check-research", "--recover"].includes(mode), usage);
	const destination = {guild: match[1], channel: match[2]};
	if (mode === "--recover") {
		assert(args.length === 2, usage);
		return {mode, ...destination};
	}
	if (mode === "--live-research" || mode === "--check-research") {
		assert(args.length === 4 && number(instance) && number(pack), usage);
		return {mode, ...destination, instance: Number(instance), pack: Number(pack), researchOnly: true};
	}
	assert(args.length === 5 && number(instance) && number(pack) && prototype.test(item), usage);
	return {mode, ...destination, instance: Number(instance), pack: Number(pack), item};
}

function identity(marker) {
	return {run: marker, name: `cr-check-${marker}`, description: `Temporary Chat Relay test ${marker}`};
}

function validateReceipt(state, opts) {
	const {target: t, phase} = state;
	assert(t?.guild === opts.guild && t.channel === opts.channel && snowflake.test(t.bot)
		&& /^[0-9a-f]{12}$/.test(t.run) && t.name === identity(t.run).name
		&& t.description === identity(t.run).description
		&& (t.researchOnly === true ? ["ready", "post", "complete"].includes(phase)
			: typeof t.item === "string" && prototype.test(t.item))
		&& Number.isSafeInteger(t.pack) && Number.isSafeInteger(t.instance)
		&& ["ready", "command", "emoji", "post", "complete"].includes(phase), "Wrong or invalid live receipt");
}

async function checkPost(io, state, record) {
	const {target: t} = state;
	for (let n = 0; n < 12; n++) {
		const sample = io.probe("sample", t);
		if (sample.pending) {
			await (io.pause ?? wait)(1000);
			continue;
		}
		assert(snowflake.test(sample.message) && sample.artwork === t.artwork, "Incorrect research artwork");
		const url = `https://discord.com/channels/${t.guild}/${t.channel}/${sample.message}`;
		record({phase: "complete", message: sample.message, url, png: sample.png});
		const size = t.size ?? 128;
		io.log(`Verified the matching ${size} × ${size} research image. Check its display in Discord Web: ${url}`);
		return;
	}
	throw new Error("Research sample not found. Check #visual-review before doing anything else.");
}

export async function run(opts, io, directory) {
	const {mode, ...selection} = opts;
	assert(["--check", "--recover", "--live", "--check-research", "--live-research"].includes(mode), usage);
	assert(Boolean(selection.researchOnly) === mode.endsWith("-research"), usage);
	const prepare = () => preflight(io, {...selection, ...identity(randomBytes(6).toString("hex"))});
	if (mode === "--check" || mode === "--check-research") {
		const {target} = prepare();
		io.log(`Checked CRE, route, pack and ${target.size} × ${target.size} artwork. No changes.`);
		return;
	}
	const recover = mode === "--recover";
	const receipt = await withReceipt(directory, opts.guild, recover, async (state, record) => {
		if (recover) {
			validateReceipt(state, opts);
			if (state.phase === "post") {
				await checkPost(io, state, record);
			} else if (state.phase !== "complete") {
				if (!state.target.researchOnly) { await cleanup(io, state, record, true); }
				record({phase: "complete", recovered: true});
			}
		} else {
			record(prepare());
			if (!state.target.researchOnly) { await exercise(io, state, record); }
			// Record intent before posting. Recovery looks up this exact marker and never sends again.
			record({phase: "post"});
			const result = io.probe("send", state.target);
			if (result.skipped || result.canPost === false) {
				record({phase: "complete", skipped: true});
				throw new Error(result.skipped ? "Research check failed before dispatch. Check the route and pack."
					: CARD_ACCESS);
			}
			await checkPost(io, state, record);
		}
		restored(io, state);
	});
	io.log(receipt ? `Original inventory verified. Local receipt ${receipt}` : "No unfinished test for this server.");
}

async function main() {
	const opts = options(process.argv.slice(2), process.env);
	if (opts.mode === "--visual") {
		const {verifyScreenshot} = await import("./visual.mjs");
		const {size, error} = await verifyScreenshot(opts.receipt, opts.screenshot);
		const delta = error.toFixed(1);
		process.stdout.write(`Matched the ${size} × ${size} image. Mean color difference ${delta} / 255.\n`);
		return;
	}
	const {games, path} = opts.mode === "--recover" ? inspectController() : await verify();
	if (opts.mode !== "--recover") {
		assert(games.some(g => g.id === opts.instance), "Choose a running development instance");
	}
	const probe = await readFile(new URL("./probe.mjs", import.meta.url));
	const io = {
		ctl: (args, input) => control(["chat-relay", ...args], input ? JSON.stringify(input) : undefined),
		probe: (action, target) => execute(controller, [
			"node", "--input-type=module", "-", action, path, JSON.stringify(target),
		], probe, `CRE ${action}`),
		log: line => process.stdout.write(`${line}\n`),
	};
	try {
		await run(opts, io, join(homedir(), ".chat-relay", "live"));
	} catch (error) {
		if (!opts.mode.startsWith("--check")) {
			process.stderr.write("Inspect CRE and use --recover with the same channel link. Do not replay writes.\n");
		}
		throw error;
	}
}

if (import.meta.main) {
	main().catch(error => {
		process.stderr.write(`${error.message}\n`);
		process.exitCode = 1;
	});
}
