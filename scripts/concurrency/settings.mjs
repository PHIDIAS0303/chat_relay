import {isDeepStrictEqual} from "node:util";
import {expect} from "@playwright/test";
import {withTwoTabs} from "./tabs.mjs";

export const prefix = "chat_relay.in_game_prefix";
export const chat = "chat_relay.channel_id";
export const maintenance = "chat_relay.maintenance_channel_id";
export const original = "[discord]";
const reads = new Set([
	"LogSetSubscriptionsRequest", "SubscriptionRequest", "ControllerConfigGetRequest",
	"InstanceConfigGetRequest", "ModPackGetDefaultRequest", "chat_relay:PluginTemplateSourcesRequest",
	"chat_relay:PluginTemplatesRequest", "chat_relay:BotStatusRequest", "chat_relay:ImageExportRequest",
	"chat_relay:ListServersRequest", "chat_relay:ListChannelsRequest", "chat_relay:CheckChannelRequest",
	"chat_relay:CheckInviteRequest",
]);

// The local stack initializes these plugins on every page. Allow only their inactive
// subscriptions and the read-only query for lineage conflicts.
const startup = new Map([
	["subspace_storage:SetStorageSubscriptionRequest", {storage: false}],
	["surface_export:SetSurfaceExportSubscriptionRequest", {
		tree: false, transfers: false, logs: false, transferId: null,
	}],
	["surface_export:ListLineageConflictsRequest", {instanceId: null}],
]);

// Only the isolated route scenarios enable instance writes. Refuse any fallback to unguarded core saves.
export function settingsAdapter(first, second, instances = false) {
	return {
		path: "/chat_relay",
		async ready(page) {
			await expect(input(page)).toHaveValue(original);
		},
		classify({name, data}) {
			if (reads.has(name)) { return undefined; }
			if (startup.has(name) && isDeepStrictEqual(data, startup.get(name))) { return undefined; }
			if (name === "chat_relay:ControllerSettingsSaveRequest") {
				const expected = data.expected[prefix];
				const next = data.fields[prefix];
				if (((expected === original && [first, second].includes(next))
					|| (expected === first && next === second))
					&& isDeepStrictEqual(data, {fields: {[prefix]: next}, expected: {[prefix]: expected}})) {
					return "prefix";
				}
			}
			if (instances && name === "chat_relay:InstanceSettingsSaveRequest") {
				return `${data.instanceId}:${Object.keys(data.fields).sort().join(",")}`;
			}
			throw new Error("Unexpected request during a settings test");
		},
	};
}

export const input = page => page.getByLabel("In-game prefix", {exact: true});
export const button = (page, name) => page.getByRole("button", {name, exact: true});
export const apply = page => button(page, "Apply");
export const submit = page => button(page, "Confirm save").click();

export async function review(page) {
	await apply(page).click();
	const dialog = page.getByRole("dialog");
	await expect(dialog).toBeVisible();
	return dialog;
}

export async function saved(page) {
	await submit(page);
	await expect(page.getByRole("dialog")).toBeHidden();
	await expect(apply(page)).toHaveCount(0);
}

export async function conflict(page, label) {
	await expect(page.getByText(`Changed since your review: ${label}.`, {exact: false})).toBeVisible();
	await expect(page.getByRole("dialog")).toBeHidden();
}

async function reviewPrefix(page, before, after) {
	const dialog = await review(page);
	await expect(dialog.getByRole("cell")).toHaveText([JSON.stringify(before), JSON.stringify(after)]);
	await expect(dialog.getByRole("row", {name: /In-game prefix/})).toBeVisible();
}

// The same scenario runs against a new disposable controller or the explicitly selected local stack.
export async function prefixConflict(browser, target, {late, first, second, read}) {
	await withTwoTabs(browser, target, settingsAdapter(first, second), async (a, b) => {
		await input(a.page).fill(first);
		await input(b.page).fill(second);
		await reviewPrefix(a.page, original, first);
		await reviewPrefix(b.page, original, second);
		expect(await read()).toBe(original);
		const saveA = async () => {
			await saved(a.page);
			expect(await read()).toBe(first);
		};
		if (late) {
			await b.interleave("prefix", () => submit(b.page), saveA);
		} else {
			await saveA();
			await submit(b.page);
		}
		await conflict(b.page, "In-game prefix");
		await expect(input(b.page)).toHaveValue(second);
		const refused = late ? [{label: "prefix", result: "responseError"}] : [];
		expect(b.writes).toEqual(refused);
		expect(await read()).toBe(first);
		await reviewPrefix(b.page, first, second);
		expect(b.writes).toEqual(refused);
		await saved(b.page);
		expect(a.writes).toEqual([{label: "prefix", result: "response"}]);
		expect(b.writes).toEqual([...refused, {label: "prefix", result: "response"}]);
		expect(await read()).toBe(second);
	});
}
