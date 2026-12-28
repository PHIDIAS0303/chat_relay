import {describe, expect, it, vi} from "vitest";
import {DEFAULT, fakeClock, instance, OTHER, setup} from "./setup.js";

fakeClock();

describe("Relay: Discord to game", () => {
	const message = (channelId: string, content = "hello") => ({channelId, authorName: "Ada", content});

	it("prints a line in every running instance that uses the channel", async () => {
		const {relay, world} = setup([
			instance(1, "Nauvis"), instance(2, "Vulcanus", OTHER), instance(3, "Gleba", DEFAULT),
			instance(4, "Fulgora", DEFAULT, false), instance(5, "Aquilo", "off"),
		]);

		await relay.receive(message(DEFAULT));

		expect(world.printed).toEqual([
			{instanceId: 1, authorName: "Ada", message: "hello"},
			{instanceId: 3, authorName: "Ada", message: "hello"},
		]);
	});

	it("still prints on the next instance when the first one is unreachable", async () => {
		const {relay, cluster, world} = setup([instance(1, "Nauvis"), instance(2, "Gleba")]);
		vi.spyOn(cluster, "print").mockRejectedValueOnce(new Error("offline"));

		await relay.receive(message(DEFAULT));

		expect(world.printed).toEqual([{instanceId: 2, authorName: "Ada", message: "hello"}]);
	});

	it("prints nothing for a channel no instance uses", async () => {
		const {relay, world} = setup();

		await relay.receive(message("333333333333333333"));

		expect(world.printed).toEqual([]);
	});

	it("prints five lines at once and drops the rest, and says so once", async () => {
		const {relay, world, logged} = setup();

		for (let line = 0; line < 8; line++) { await relay.receive(message(DEFAULT, `line ${line}`)); }

		expect(world.printed).toHaveLength(5);
		expect(logged("warn").filter(text => text.includes("Rate limiting"))).toHaveLength(1);
	});

	it("reports an unreachable instance once without repeating the failed message", async () => {
		const {relay, world, logged} = setup();
		world.printError = new Error("instance is stopping, rejected: private line");

		await relay.receive(message(DEFAULT, "private line"));
		await relay.receive(message(DEFAULT, "private line"));

		expect(logged("error").join(" ")).not.toContain("private line");
		expect(logged("error").filter(text => text.includes("Failed to relay Discord chat to Nauvis"))).toHaveLength(1);
	});

	it("still reaches the other servers when one cannot be reached", async () => {
		const {relay, cluster, logged} = setup([instance(1, "Nauvis"), instance(2, "Vulcanus")]);
		const print = vi.spyOn(cluster, "print").mockRejectedValueOnce(new Error("host is gone"));

		await relay.receive(message(DEFAULT));

		expect(print.mock.calls).toEqual([[1, "Ada", "hello"], [2, "Ada", "hello"]]);
		expect(logged("error")).toEqual([expect.stringContaining("Failed to relay Discord chat to Nauvis")]);
	});

	it("says it again when an instance cannot be reached after it took a line", async () => {
		const {relay, world, logged} = setup();
		const failures = () => logged("error").filter(text => text.includes("Failed to relay Discord chat to Nauvis"));

		world.printError = new Error("instance is stopping");
		await relay.receive(message(DEFAULT));
		world.printError = null;
		await relay.receive(message(DEFAULT));
		expect(world.printed).toHaveLength(1);
		world.printError = new Error("instance is stopping");
		await relay.receive(message(DEFAULT));
		await relay.receive(message(DEFAULT));

		expect(failures()).toHaveLength(2);
	});

	it("follows a channel that was changed", async () => {
		const {relay, world} = setup();

		await relay.receive(message(OTHER));
		world.instances = [instance(1, "Nauvis", OTHER)];
		relay.channelsChanged();
		await relay.receive(message(OTHER));

		expect(world.printed).toHaveLength(1);
	});

	it("stops printing in an instance that stopped", async () => {
		const {relay, world} = setup();

		world.instances = [instance(1, "Nauvis", "", false)];
		relay.instanceStatusChanged(world.instances[0]!, "running", "stopped");
		await relay.receive(message(DEFAULT));

		expect(world.printed).toEqual([]);
	});
});
