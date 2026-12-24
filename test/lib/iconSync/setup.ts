import {mkdtemp, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {PNG} from "pngjs";
import {afterEach, beforeEach, expect, vi} from "vitest";
import type {ApplicationEmoji, EmojiSession} from "../../../discord/index.js";
import {RemoveAppIconRequest} from "../../../index.js";
import {exportedIconLookup} from "../../../lib/exportedIcons.js";
import type {IconPack} from "../../../lib/iconPack.js";
import {IconRegistry, type IconRef} from "../../../lib/iconRegistry.js";
import {IconSync} from "../../../lib/iconSync.js";
import fixture from "../../fixtures/chat-relay-v1.json" with {type: "json"};
import {publishing, replay} from "../graphicsFixture.js";

export const plate: IconRef = {category: "item", id: "iron-plate"};
export const unit: IconRef = {category: "item", id: "processing-unit"};
export const planet: IconRef = {category: "space-location", id: "nauvis"};
export const pilot = [plate, unit, planet];
export const app = "123456789012345678";
export const admin = "operator";
export const pack: IconPack = {id: 77, isDeleted: false, updatedAtMs: 1};
export let directory: string;
export let catalog: ReturnType<typeof publishing>;
export function tile(category: string, name: string, source: string, type = category) {
	const original = fixture.icons.find(icon => icon.name === source)!;
	return {...original, type, category, name};
}
export const catalogIcons = [
	tile("item", plate.id, "iron-plate"), tile("item", unit.id, "shared"), tile("item", "copy", "iron-plate"),
	tile("space-location", planet.id, "nauvis", "planet"), tile("space-location", "copy", "iron-plate"),
	tile("quality", "legendary", "nauvis"), tile("quality", "normal", "iron-plate"),
];
export function lookup() {
	return exportedIconLookup(directory, catalog.provider, vi.fn());
}

/** Point the next lookup at another catalog. Everything that was made before keeps the old one. */
export function replaceCatalog(next: typeof catalog) { catalog = next; }

/** Give each test an empty directory for saved emojis and a published catalog for the packs 77, 87 and 88. */
export function temporaryCatalog() {
	beforeEach(async () => {
		directory = await mkdtemp(join(tmpdir(), "chat-relay-icons-"));
		catalog = publishing(replay(catalogIcons), [77, 87, 88]);
	});

	afterEach(async () => {
		vi.restoreAllMocks();
		await rm(directory, {recursive: true, force: true});
	});
}

export function setup() {
	const inventory: ApplicationEmoji[] = [];
	let nextId = 0;
	const create = vi.fn(async (name: string, png: Buffer) => {
		const image = PNG.sync.read(png);
		expect([image.width, image.height]).toEqual([128, 128]);
		expect(name).toMatch(/^[a-z0-9_]{2,32}$/);
		const entry = {name, id: `99999999999999999${nextId}`};
		nextId += 1;
		inventory.push(entry);
		return entry;
	});
	const list = vi.fn(async () => inventory.map(entry => ({...entry})));
	const state = {
		session: {applicationId: app, generation: Symbol("bot"), list, create} as EmojiSession,
		pack: {...pack}, allowed: true,
	};
	const instancePack = vi.fn((id: number) => (id === 1 ? state.pack : {...pack, id: 88}));
	const mayManage = vi.fn((operator: string) => state.allowed && operator === admin);
	const packs = new Map([[77, state.pack], [88, {...pack, id: 88}]]);
	const restart = () => new IconSync({
		directory,
		session: () => state.session,
		pack: instancePack,
		packById: id => packs.get(id),
		mayManage,
		warn: vi.fn(),
	}, lookup());
	const engine = restart();
	const registry = new IconRegistry(directory, app);
	return {inventory, create, list, state, restart, engine, registry, instancePack, packs, mayManage};
}

export async function removalSetup() {
	const world = setup();
	const {engine, inventory, state} = world;
	const remove = vi.fn(async (id: string) => {
		const index = inventory.findIndex(emoji => emoji.id === id);
		if (index < 0) { throw new Error("Already gone"); }
		inventory.splice(index, 1);
	});
	state.session = {...state.session, remove};
	const alias = {category: "item", id: "copy"} as const;
	await engine.apply(admin, (await engine.plan(admin, 1, [plate, alias, unit])).id);
	await engine.apply(admin, (await engine.plan(admin, 2, [plate])).id);
	const report = await engine.doctor({packId: 77});
	const row = report.rows.find(r => r.id === plate.id)!;
	expect(row.removal).toMatchObject({entries: 3, packs: 2});
	const request = new RemoveAppIconRequest(app, row.emojiId!, row.emojiName!, 77,
		{category: "item", id: plate.id}, row.removal!.fingerprint);
	return {...world, report, request, remove, alias, check: vi.fn()};
}

export const serverId = "223456789012345678";
export const elsewhere = "323456789012345678";
export const target = {packId: pack.id};
export const variant = {...unit, quality: "legendary"};
export function withServer() {
	const mocks = setup();
	const server = {
		id: serverId, name: "Factory", applicationId: app, capacity: 50, used: 48, canCreate: true,
		emojis: [] as ApplicationEmoji[],
	};
	const listServer = vi.fn(async (id: string) => {
		expect(id).toBe(serverId);
		return structuredClone(server);
	});
	const upload = vi.fn(async (id: string, name: string, png: Buffer) => {
		expect(id).toBe(serverId);
		expect(PNG.sync.read(png).width).toBe(128);
		expect(name).toMatch(/^[a-z0-9_]{2,32}$/);
		const emoji = {id: String(700000000000000000n + BigInt(server.used)), name};
		server.used += 1;
		server.emojis.push(emoji);
		return emoji;
	});
	mocks.state.session = {...mocks.state.session, server: {inventory: listServer, create: upload}};
	return {...mocks, server, listServer, upload};
}
