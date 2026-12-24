import {mkdtemp, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {beforeEach, expect, it, onTestFinished, vi} from "vitest";
import {AppEmojiNamesRequest, RemoveAppIconRequest, RemoveEmojiRequest, RenameEmojiRequest} from "../../index.js";
import {exportedIconLookup} from "../../lib/exportedIcons.js";
import {IconRegistry} from "../../lib/iconRegistry.js";
import {IconSync} from "../../lib/iconSync.js";
import {pack, plate, publishing} from "./graphicsFixture.js";

const app = "123456789012345678";
const target = {packId: pack.id};
const guild = "200000000000000001";
const external = {id: "300000000000000001", name: "external"};
let directory: string;

beforeEach(async () => {
	directory = await mkdtemp(join(tmpdir(), "chat-relay-failures-"));
	onTestFinished(async () => {
		vi.restoreAllMocks();
		await rm(directory, {recursive: true, force: true});
	});
});

function setup() {
	const emojis = [external];
	const list = vi.fn(async () => [...emojis]);
	const rename = vi.fn(async (id: string, name: string) => ({id, name}));
	const remove = vi.fn(async () => {});
	const session = {
		applicationId: app, generation: Symbol("bot"), list, rename, remove,
		create: async (name: string) => {
			emojis.push({id: "300000000000000002", name});
			return emojis[1];
		},
	};
	const warn = vi.fn();
	const engine = new IconSync({
		directory, session: () => session, pack: () => pack, packById: () => pack, mayManage: () => true, warn,
	}, exportedIconLookup(directory, publishing().provider, vi.fn()));
	return {engine, warn, list, rename, remove};
}

/** The admin reads the fixed text. Only the log has the cause. */
async function expectCause(action: Promise<unknown>, warn: ReturnType<typeof vi.fn>, text: string, cause: string) {
	await expect(action).rejects.toThrow(expect.objectContaining({message: text}));
	expect(warn.mock.calls).toEqual([[`[Chat Relay] ${text} Reason: ${cause}`]]);
}

/** Upload the plate, and return what the admin sends to remove it. */
async function removal(engine: IconSync) {
	await engine.apply("admin", (await engine.plan("admin", target, [plate])).id);
	const row = (await engine.doctor(target)).rows.find(({id, category}) => id === plate.id && category === "item")!;
	return new RemoveAppIconRequest(app, row.emojiId!, row.emojiName!, pack.id, plate, row.removal!.fingerprint);
}

it("logs why a registered emoji was not checked or removed", async () => {
	const {engine, warn, list, remove} = setup();
	const request = await removal(engine);
	list.mockRejectedValueOnce(new Error("no list"));
	await expectCause(engine.removeAppIcon(() => {}, request), warn,
		"Could not verify the emoji. Refresh and try again.", "no list");
	warn.mockClear();
	remove.mockRejectedValueOnce(new Error("no removal"));
	await expectCause(engine.removeAppIcon(() => {}, request), warn,
		"Could not confirm emoji removal. Refresh before trying again.", "no removal");
});

it("logs the disk error when a removed emoji stays in the registry", async () => {
	const {engine, warn} = setup();
	const request = await removal(engine);
	vi.spyOn(IconRegistry.prototype, "write").mockRejectedValue(new Error("ENOSPC: no space left on device"));
	await expectCause(engine.removeAppIcon(() => {}, request), warn,
		"Emoji removed. Failed to update the registry. Refresh the list.", "ENOSPC: no space left on device");
});

it("logs why Discord did not list, rename or remove an emoji", async () => {
	const {engine, warn, list, rename, remove} = setup();
	list.mockRejectedValueOnce(new Error("no list"));
	await expectCause(engine.external(() => {}), warn,
		"Could not check external emojis. Refresh and try again.", "no list");
	warn.mockClear();
	list.mockResolvedValueOnce([external, external]);
	await expectCause(engine.external(() => {}), warn,
		"Could not check external emojis. Refresh and try again.", "Duplicate emoji IDs");
	warn.mockClear();
	rename.mockRejectedValueOnce(new Error("no rename"));
	await expectCause(engine.rename(() => {}, new RenameEmojiRequest(app, external.id, external.name, "other")), warn,
		"Could not confirm emoji rename. Refresh before trying again.", "no rename");
	warn.mockClear();
	remove.mockRejectedValueOnce(new Error("no removal"));
	await expectCause(engine.remove(() => {}, new RemoveEmojiRequest(app, external.id, external.name)), warn,
		"Could not confirm emoji removal. Refresh before trying again.", "no removal");
});

it("logs why app emoji names could not be confirmed", async () => {
	const {engine, warn, list} = setup();
	list.mockRejectedValueOnce(new Error("no list"));
	await expectCause(
		engine.names(() => {}, new AppEmojiNamesRequest(app, pack.id, false)), warn,
		"Could not confirm app emoji names. Preview again before retrying.", "no list");
});

it("names the server whose emojis could not be read", async () => {
	const {engine, warn} = setup();
	await engine.doctor(target, guild);
	expect(warn.mock.calls.flat()).toEqual([
		"[Chat Relay] Check the bot’s access to this Discord server and refresh. " +
		`Reason: server ${guild}, Server emojis unavailable`,
	]);
});

it("logs once why a repeated check cannot read the registry or Discord, and never reports it", async () => {
	const {engine, warn, list} = setup();
	const file = join(directory, `chat-relay-icons-${app}.json`);
	await writeFile(file, "damaged");
	list.mockRejectedValueOnce(new Error("no list")).mockRejectedValueOnce(new Error("no list"));
	const report = await engine.doctor(target);
	await engine.doctor(target);
	const registry = "[Chat Relay] Check the controller registry file and restore a valid backup for this" +
		" destination. Reason: Unreadable icon registry";
	const discord = "[Chat Relay] Check Discord application access and retry the inventory read. Reason: no list";
	expect(warn.mock.calls.flat()).toEqual([registry, discord]);
	expect(JSON.stringify(report)).not.toMatch(/Unreadable|no list/);
	// Both work again, so their next failure is news.
	await rm(file);
	await engine.doctor(target);
	await writeFile(file, "damaged");
	list.mockRejectedValueOnce(new Error("no list"));
	await engine.doctor(target);
	expect(warn.mock.calls.flat()).toEqual([registry, discord, registry, discord]);
});
