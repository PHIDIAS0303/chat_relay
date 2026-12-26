import {Routes} from "discord.js";
import {describe, it} from "vitest";
import {DISCORD_JS} from "../discord/bot.js";
import {FakeDiscord} from "./discord/fakeDiscord.js";

describe("A test that sends a request to the real network fails, also when the error was caught", () => {
	const ask = () => DISCORD_JS.rest("token").get(Routes.user("@me")).catch(() => {});

	it.fails("without a FakeDiscord", ask);

	it.fails("after a FakeDiscord was closed", async () => {
		await new FakeDiscord().close();
		await ask();
	});

	it.fails("with fetch", async () => {
		await fetch("http://127.0.0.1:65000/").catch(() => {});
	});
});
