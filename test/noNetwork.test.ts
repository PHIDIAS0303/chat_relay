import {REST, Routes} from "discord.js";
import {describe, it} from "vitest";
import {FakeDiscord} from "./discord/fakeDiscord.js";

describe("A test that sends a request to the real network fails, also when the error was caught", () => {
	// Even if the guard regresses, this probe must never target Discord.
	const api = "http://127.0.0.1:65000";
	const ask = () => new REST({api, version: "10", retries: 0}).setToken("token")
		.get(Routes.user("@me")).catch(() => {});

	it.fails("without a FakeDiscord", ask);

	it.fails("after a FakeDiscord was closed", async () => {
		await new FakeDiscord().close();
		await ask();
	});

	it.fails("with fetch", async () => {
		await fetch(api).catch(() => {});
	});
});
