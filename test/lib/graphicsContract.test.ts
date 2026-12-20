import {mkdtemp, readFile, readdir, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {pathToFileURL} from "node:url";
import {Check as matches} from "@sinclair/typebox/value";
import {PNG} from "pngjs";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import type {ApplicationEmoji} from "../../discord/index.js";
import {IconThumbnailsRequest, plugin, THUMBNAIL_BATCH} from "../../index.js";
import {exportedIconLookup} from "../../lib/exportedIcons.js";
import {type GraphicsReader} from "../../lib/graphics.js";
import {formatDoctor, IconDoctorRequest, IconReportSchema} from "../../lib/iconReport.js";
import {IconSync} from "../../lib/iconSync.js";
import {decode, pack, planet, plate, publishing, replay, snapshot, variant, writeLegacy} from "./graphicsFixture.js";

let directory: string;
beforeEach(async () => {
	directory = await mkdtemp(join(tmpdir(), "chat-relay-contract-"));
	await writeLegacy(directory);
});
afterEach(async () => {
	await rm(directory, {recursive: true, force: true});
});

function harness(reader = replay()) {
	const control = publishing(reader);
	const remote: ApplicationEmoji[] = [];
	const create = vi.fn(async (name: string, _png: Buffer) => {
		const emoji = {name, id: String(900000000000000000n + BigInt(remote.length))};
		remote.push(emoji);
		return emoji;
	});
	const session = {
		applicationId: "123456789012345678", generation: Symbol("bot"), create,
		list: vi.fn(async () => [...remote]),
	};
	const images = exportedIconLookup(directory, control.provider);
	let active = pack;
	const engine = new IconSync({
		directory, session: () => session, pack: () => active, mayManage: id => id === "operator",
	}, images);
	return {...control, engine, images, create, session, reassign() { active = {...pack, id: 43}; }};
}

async function checkContract(reader: GraphicsReader) {
	const {engine, create, images, openReader} = harness(reader);
	const report = await engine.doctor(1);
	expect(matches(IconReportSchema, JSON.parse(JSON.stringify(report)))).toBe(true);
	expect(report).toMatchObject({sheet: null, usable: 5, unique: 4, creates: 4, exitCode: 0});
	expect(formatDoctor(report)).toContain("Graphics • Usable 5");
	expect(formatDoctor({...report, exportedAt: "2026-01-01"})).toContain("Graphics · Clusterio export 2026-01-01");
	expect(report.qualities).toEqual([expect.objectContaining({id: "legendary", label: "Sample legendary"})]);
	expect(report.rows.map(row => row.id).sort()).toEqual(["iron-plate", "nauvis", "orbit", "plate-alias", "shared"]);
	expect(JSON.stringify(report)).not.toMatch(/private|catalog|iVBOR|"x":|"y":/);
	expect(await images.preview(pack)).toMatchObject({achievements: 1, research: 1});
	expect(decode((await images.icon(pack, "achievement", "first-step"))!).width).toBe(128);
	expect(decode((await images.icon(pack, "technology", "mining-productivity"))!).width).toBe(128);
	const selection = report.rows.filter(row => row.category === "item").map(({id, category}) => ({category, id}));
	const thumbs = await engine.thumbnails(1, [plate, variant, planet], report.revision!);
	expect(matches(IconThumbnailsRequest.Response.jsonSchema, thumbs)).toBe(true);
	const previews = thumbs.map(png => decode(png!));
	expect(previews.map(image => image.width)).toEqual([32, 32, 32]);
	expect(previews.map(image => image.data[31 * 32 * 4])).toEqual([40, 70, 120]);
	const plan = await engine.plan("operator", 1, [...selection, variant]);
	expect(plan.revision).toBe(report.revision);
	expect(plan.creates).toBe(3);
	expect(plan.rows.filter(row => row.action === "reuse")).toHaveLength(1);
	expect(create).not.toHaveBeenCalled();
	expect(await readdir(directory)).toHaveLength(3);
	expect(openReader).toHaveBeenCalledOnce();
	await engine.apply("operator", plan.id);
	expect(create).toHaveBeenCalledTimes(3);
	const id = engine.lookup(1, variant)?.id;
	expect(id).toBeDefined();
	expect(engine.lookup(1, plate)).toEqual(engine.lookup(1, {...plate, id: "plate-alias"}));
	expect(engine.lookup(1, planet)).toBeUndefined();
	const composite = PNG.sync.read(create.mock.calls[2][1]);
	expect(composite.width).toBe(128);
	expect(composite.data[127 * 128 * 4]).toBe(previews[1].data[31 * 32 * 4]);
	expect(composite.data[0]).toBe(previews[1].data[0]);
	expect((await engine.doctor(1)).counts?.unchanged).toBe(4);
	expect((await engine.plan("operator", 1, [variant])).creates).toBe(0);
	expect(create).toHaveBeenCalledTimes(3);
}

describe("Graphics inventory and operator approval", () => {
	it("replays the provider's portable contract with no private package", async () => {
		await checkContract(replay());
	});

	it("falls back on an unreadable catalog without approving ordinary artwork as Graphics", async () => {
		const {engine, openReader, create} = harness();
		openReader.mockRejectedValueOnce(new Error("invalid sheet"));
		const legacy = await engine.doctor(1);
		expect(legacy.sheet).toBe(pack.exportManifest!.assets.spritesheet);
		expect(legacy.usable).toBe(2);
		expect(formatDoctor(legacy)).not.toContain("Graphics");
		await expect(engine.plan("operator", 1, [plate])).rejects.toThrow("Export changed");
		const recovered = await engine.doctor(1);
		expect(recovered.revision).not.toBe(legacy.revision);
		expect(recovered.usable).toBe(5);
		expect(create).not.toHaveBeenCalled();
	});

	it("restricts previews to bounded, authorized prototype lookups against one revision", async () => {
		const {engine, session} = harness();
		const checkPermission = vi.fn();
		IconThumbnailsRequest.permission({checkPermission} as Parameters<typeof IconDoctorRequest.permission>[0]);
		expect(checkPermission.mock.calls).toEqual([
			["core.controller.get_config"], ["core.instance.get_config"], ["chat_relay.channel.check"],
		]);
		expect(plugin.messages).toContain(IconThumbnailsRequest);
		const revision = (await engine.doctor(1)).revision!;
		const schema = IconThumbnailsRequest.jsonSchema;
		const query = new IconThumbnailsRequest(1, revision, [variant]);
		expect(matches(schema, query)).toBe(true);
		expect(IconThumbnailsRequest.fromJSON(query)).toEqual(query);
		expect(matches(schema, {...query, directory: "private"})).toBe(false);
		expect(matches(schema, {...query, revision: "unbound"})).toBe(false);
		expect(matches(schema, {...query, selection: [{...plate, png: "data"}]})).toBe(false);
		expect(matches(schema, {...query, selection: Array(THUMBNAIL_BATCH + 1).fill(plate)})).toBe(false);
		await engine.thumbnails(1, [variant], revision);
		expect(session.list).toHaveBeenCalledOnce();
		expect(session.create).not.toHaveBeenCalled();
	});

	it("invalidates reviews and thumbnails on same-revision publication before any Discord write", async () => {
		const {engine, create, publish} = harness();
		const plan = await engine.plan("operator", 1, [plate]);
		publish({...snapshot, fingerprint: "f".repeat(64)});
		await expect(engine.thumbnails(1, [plate], plan.revision)).rejects.toThrow("Export changed");
		await expect(engine.apply("operator", plan.id)).rejects.toThrow("Stale icon review");
		expect(create).not.toHaveBeenCalled();
		expect(await readdir(directory)).toHaveLength(3);
	});

	it("discards an inventory if the instance switches packs during catalog loading", async () => {
		const {engine, openReader, reassign, create} = harness();
		openReader.mockImplementationOnce(async () => { reassign(); return replay(); });
		await expect(engine.doctor(1)).rejects.toThrow("Export changed during check");
		expect(create).not.toHaveBeenCalled();
	});

	it("discards in-flight thumbnails when their instance switches packs", async () => {
		const {engine, reassign, create} = harness();
		const report = await engine.doctor(1);
		const request = engine.thumbnails(1, [plate], report.revision!);
		reassign();
		await expect(request).rejects.toThrow("Export changed");
		expect(create).not.toHaveBeenCalled();
	});

	it("stops between uploads if the catalog disappears, leaving no stale bindings", async () => {
		const {engine, create, current} = harness();
		const plan = await engine.plan("operator", 1, [plate, planet]);
		const send = create.getMockImplementation()!;
		create.mockImplementationOnce(async (name, png) => {
			current.clear();
			return send(name, png);
		});
		await expect(engine.apply("operator", plan.id)).rejects.toThrow("Bot or export changed");
		expect(create).toHaveBeenCalledOnce();
		expect(engine.lookup(1, plate)).toBeUndefined();
		expect(engine.lookup(1, planet)).toBeUndefined();
	});

	it("revalidates identical pixels after a repack and never silently rebinds changed pixels", async () => {
		const {engine, publish, openReader, create, current} = harness();
		await engine.apply("operator", (await engine.plan("operator", 1, [plate])).id);
		const original = engine.lookup(1, plate);
		expect(original).toBeDefined();
		publish({...snapshot, fingerprint: "a".repeat(64)});
		expect(engine.lookup(1, plate)).toBeUndefined();
		expect((await engine.doctor(1)).counts?.unchanged).toBe(1);
		expect(engine.lookup(1, plate)).toEqual(original);
		openReader.mockResolvedValueOnce({...replay(), getPixels(type, name) {
			const icon = PNG.sync.read(replay().getIcon(type, name)!.png);
			icon.data[0] += 1;
			return icon;
		}});
		publish({...snapshot, fingerprint: "b".repeat(64)});
		expect((await engine.doctor(1)).counts?.changed).toBe(1);
		expect(engine.lookup(1, plate)).toBeUndefined();
		current.clear();
		expect((await engine.doctor(1)).counts?.changed).toBe(1);
		expect(create).toHaveBeenCalledOnce();
	});
});

// Local cross-repository check. Public CI runs the identical assertions against the portable JSON.
const root = process.env.GRAPHICS_CHECKOUT;
if (root) {
	it("regenerates the contract with the real Graphics exporter and consumes its native reader", async () => {
		const file = join(root, "test/fixtures/open-chat-relay.mjs");
		const {openChatRelayFixture, serializeFixture} = await import(pathToFileURL(file).href);
		const copy = await readFile(new URL("../fixtures/chat-relay-v1.json", import.meta.url), "utf8");
		expect(await readFile(join(root, "test/fixtures/chat-relay-v1.json"), "utf8")).toBe(copy);
		expect(await serializeFixture()).toBe(copy);
		const reader = await openChatRelayFixture();
		expect(reader.fingerprint).toBe(snapshot.fingerprint);
		const png = vi.spyOn(reader, "getIcon");
		await checkContract(reader);
		expect(png).not.toHaveBeenCalled();
	});
}
