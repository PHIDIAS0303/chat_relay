import {isDeepStrictEqual} from "node:util";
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
			await input(page).waitFor();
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

/** Opens the review of the draft. */
export async function review(page) {
	await apply(page).click();
	const dialog = page.getByRole("dialog");
	await dialog.waitFor();
	return dialog;
}

/** Confirms the open review and waits until nothing is left to apply. */
export async function saved(page) {
	await submit(page);
	await page.getByRole("dialog").waitFor({state: "hidden"});
	await apply(page).waitFor({state: "detached"});
}

export const conflictNotice = (page, label) => (
	page.getByText(`Changed since your review: ${label}.`, {exact: false})
);

async function reviewPrefix(page) {
	const dialog = await review(page);
	await dialog.getByRole("row", {name: /In-game prefix/}).waitFor();
	return dialog.getByRole("cell").allTextContents();
}

/**
 * Two tabs save another prefix. The second save is refused, reviewed again and then confirmed. Returns what both tabs
 * showed and wrote and what was stored after each step. The caller decides what is right.
 * The same scenario runs against a new disposable controller or the explicitly selected local stack.
 */
export async function prefixConflict(browser, target, {late, first, second, read}) {
	const seen = {};
	await withTwoTabs(browser, target, settingsAdapter(first, second), async (a, b) => {
		const writes = () => structuredClone({a: a.writes, b: b.writes});
		await input(a.page).fill(first);
		await input(b.page).fill(second);
		seen.drafted = {a: await reviewPrefix(a.page), b: await reviewPrefix(b.page), stored: await read()};
		const saveA = async () => {
			await saved(a.page);
			seen.competing = {stored: await read()};
		};
		if (late) {
			await b.interleave("prefix", () => submit(b.page), saveA);
		} else {
			await saveA();
			await submit(b.page);
		}
		await conflictNotice(b.page, "In-game prefix").waitFor();
		await b.page.getByRole("dialog").waitFor({state: "hidden"});
		seen.refused = {draft: await input(b.page).inputValue(), writes: writes(), stored: await read()};
		seen.reviewed = {b: await reviewPrefix(b.page), writes: writes()};
		await saved(b.page);
		seen.confirmed = {writes: writes(), stored: await read()};
	});
	return seen;
}
