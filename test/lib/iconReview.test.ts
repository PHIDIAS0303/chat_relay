import {describe, expect, it} from "vitest";

import {RemoveAppIconRequest, RemoveServerIconRequest, type IconReview} from "../../index.js";
import type {IconReport, ReportRow} from "../../lib/iconReport.js";
import {planProblem, removalRequest, UNVERIFIED_SELECTION} from "../../lib/iconReview.js";

const APP = "100000000000000001";
const SERVER = {id: "100000000000000002", name: "Solar", capacity: 50, canCreate: true};
const EMOJI = "100000000000000003";
const NOW = 1_000;

const plate: ReportRow = {category: "item", id: "iron-plate", label: "Iron plate", state: "new", conflict: false};
const water: ReportRow = {category: "fluid", id: "water", label: "Water", state: "new", conflict: false};
const rows = [plate, water];

const report: IconReport = {
	server: SERVER, packId: 7, packName: "Pack 7", exportedAt: null, checkedAt: 0, applicationId: APP,
	used: 40, remaining: 10, pending: 0, usable: 2, unique: 2, creates: 2,
	counts: {new: 2, changed: 0, unchanged: 0, missing: 0, unused: 0, unavailable: 0},
	steps: [], exitCode: 0, sheet: null, revision: "r1", qualities: [], rows,
};
const plan: IconReview = {
	id: "review", serverId: SERVER.id, serverName: SERVER.name, revision: "r1", expires: NOW + 1,
	applicationId: APP, packId: 7, creates: 2, remaining: 10,
	rows: [{category: "item", id: "iron-plate", action: "create"}, {category: "fluid", id: "water", action: "reuse"}],
};
const check = (changes: Partial<IconReview>) => planProblem({...plan, ...changes}, report, rows, SERVER.id, NOW);

describe("planProblem", () => {
	it("accepts a plan for the reviewed inventory and selection", () => {
		expect(check({})).toBeUndefined();
		expect(check({rows: [{...plan.rows[0], action: "retry"}, plan.rows[1]]})).toBeUndefined();
	});

	it("accepts a plan for the app, which names no server", () => {
		const app = {...report, server: undefined};
		const own = {...plan, serverId: undefined, serverName: undefined};
		expect(planProblem(own, app, rows, undefined, NOW)).toBeUndefined();
		expect(planProblem(plan, app, rows, undefined, NOW)).toBe(UNVERIFIED_SELECTION);
		expect(planProblem(own, report, rows, SERVER.id, NOW)).toBe(UNVERIFIED_SELECTION);
	});

	it.each<[string, Partial<IconReview>]>([
		["server", {serverId: "100000000000000009"}],
		["server name", {serverName: "Solar Two"}],
		["revision", {revision: "r2"}],
		["application", {applicationId: "100000000000000009"}],
		["pack", {packId: 8}],
		["expiry, at the moment it expires", {expires: NOW}],
		["row count, when one is missing", {rows: plan.rows.slice(0, 1)}],
		["row count, when one was added", {rows: [...plan.rows, plan.rows[0]]}],
		["row order", {rows: plan.rows.toReversed()}],
		["row category", {rows: [{...plan.rows[0], category: "entity"}, plan.rows[1]]}],
		["row ID", {rows: [plan.rows[0], {...plan.rows[1], id: "steam"}]}],
		["row quality", {rows: [{...plan.rows[0], quality: "rare"}, plan.rows[1]]}],
		["conflict", {rows: [plan.rows[0], {...plan.rows[1], action: "conflict"}]}],
		["unavailable icon", {rows: [plan.rows[0], {...plan.rows[1], action: "unavailable"}]}],
	])("refuses a plan with another %s", (_name, changes) => {
		expect(check(changes)).toBe("Couldn’t verify the selection. Refresh and try again.");
		// A plan that is not for this selection says nothing about its size.
		expect(check({...changes, remaining: 0})).toBe(UNVERIFIED_SELECTION);
	});

	it("fills the last slot and no more", () => {
		expect(check({creates: 10})).toBeUndefined();
		expect(check({creates: 11})).toBe("Selection needs 11 slots. 10 available. Select fewer icons.");
		expect(check({creates: 0, remaining: 0})).toBeUndefined();
	});
});

describe("removalRequest", () => {
	const removal = {entries: 1, packs: 1, fingerprint: "a".repeat(64)};
	const row: ReportRow = {...plate, state: "unchanged", emojiId: EMOJI, emojiName: "iron_plate", removal};
	const target = {applicationId: APP, packId: 7, server: undefined};
	const fields = {
		applicationId: APP, id: EMOJI, oldName: "iron_plate", packId: 7,
		ref: {category: "item", id: "iron-plate"}, fingerprint: removal.fingerprint,
	};

	it("removes from the app only when the report has no server", () => {
		const request = removalRequest(target, row);
		expect(request).toBeInstanceOf(RemoveAppIconRequest);
		expect({...request}).toEqual(fields);
	});

	it("names the server of the report", () => {
		const request = removalRequest({...target, server: SERVER}, row);
		expect(request).toBeInstanceOf(RemoveServerIconRequest);
		expect({...request}).toEqual({...fields, serverId: SERVER.id, serverName: SERVER.name});
	});

	it.each<[string, Partial<ReportRow>]>([
		["without an emoji name", {emojiName: undefined}],
		["without an emoji ID", {emojiId: undefined}],
		["without a reviewed removal", {removal: undefined}],
		["for a quality", {category: "quality"}],
		["with a conflict", {conflict: true}],
		["that changed", {state: "changed"}],
		["that is missing", {state: "missing"}],
		["of unknown state", {state: "unknown"}],
	])("refuses a row %s", (_name, changes) => {
		for (const server of [undefined, SERVER]) {
			expect(() => removalRequest({...target, server}, {...row, ...changes})).toThrow("Invalid removal target");
		}
	});
});
