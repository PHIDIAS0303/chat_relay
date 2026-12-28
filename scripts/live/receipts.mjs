// A live run has one durable journal per server across checkouts. Never record
// bot tokens, config, Discord messages, command definitions or signed image URLs.
/* eslint-disable node/no-sync */
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {
	existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync,
} from "node:fs";
import {join} from "node:path";

function read(file) {
	assert(lstatSync(file).isFile(), "Unexpected receipt path");
	try {
		return JSON.parse(readFileSync(file, "utf8"));
	} catch {
		throw new Error("Unreadable live receipt. Inspect locally before retrying.");
	}
}

function fresh(file, value) {
	writeFileSync(file, JSON.stringify(value), {flag: "wx", mode: 0o600, flush: true});
}

function clearStale(file, recover) {
	assert(recover, "Live test lock found. Check for an active test before recovery.");
	const {pid} = read(file);
	assert(Number.isInteger(pid) && pid > 0, "Unknown live check owner");
	try {
		process.kill(pid, 0);
		throw new Error("Another live check is running");
	} catch (error) {
		if (error.code !== "ESRCH") { throw error; }
	}
	unlinkSync(file);
}

export async function withReceipt(directory, guild, recover, operation) {
	mkdirSync(directory, {recursive: true, mode: 0o700});
	const active = join(directory, `${guild}.json`);
	// Claim before listing. Two recoveries can both back off, but neither can
	// unlink the other's new claim when clearing a dead process's stale file.
	const lock = `${guild}.${randomUUID()}.lock`;
	fresh(join(directory, lock), {pid: process.pid});
	try {
		for (const name of readdirSync(directory)) {
			if (name !== lock && name.startsWith(`${guild}.`) && name.endsWith(".lock")) {
				clearStale(join(directory, name), recover);
			}
		}
		if (!recover && existsSync(active)) { throw new Error("Unfinished live test. Run --recover first."); }
		if (recover && !existsSync(active)) { return null; }
		const state = recover ? read(active) : {};
		const record = patch => {
			const next = `${active}.${randomUUID()}.tmp`;
			fresh(next, {...state, ...patch});
			renameSync(next, active);
			Object.assign(state, patch);
		};
		await operation(state, record);
		const receipt = join(directory, `${state.target.run}.json`);
		assert(!existsSync(receipt), "Receipt already exists");
		renameSync(active, receipt);
		return receipt;
	} finally {
		unlinkSync(join(directory, lock));
	}
}
