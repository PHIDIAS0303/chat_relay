import {afterEach, describe, expect, it, vi} from "vitest";

import {Serial} from "../../lib/serial.js";

describe("Serial", () => {
	afterEach(() => { vi.useRealTimers(); });

	it("runs one at a time, in the order they were given", async () => {
		vi.useFakeTimers();
		const serial = new Serial();
		const seen: string[] = [];
		const task = (name: string, wait: number) => () => new Promise<string>((resolve) => {
			seen.push(`${name} starts`);
			setTimeout(() => {
				seen.push(`${name} ends`);
				resolve(name);
			}, wait);
		});

		const results = Promise.all([serial.run(task("a", 20)), serial.run(task("b", 1))]);
		await vi.runAllTimersAsync();

		expect(await results).toEqual(["a", "b"]);
		expect(seen).toEqual(["a starts", "a ends", "b starts", "b ends"]);
	});

	it("hands a failure to whoever asked, and runs the next one", async () => {
		const serial = new Serial();
		const failed = serial.run(async () => { throw new Error("no"); });
		const next = serial.run(async () => "yes");

		await expect(failed).rejects.toThrow("no");
		await expect(next).resolves.toBe("yes");
	});
});
